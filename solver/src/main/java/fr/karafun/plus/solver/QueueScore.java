package fr.karafun.plus.solver;

import ai.timefold.solver.core.api.score.HardMediumSoftScore;
import ai.timefold.solver.core.api.score.calculator.EasyScoreCalculator;
import java.util.Arrays;
import java.util.HashMap;
import java.util.IdentityHashMap;
import java.util.List;
import java.util.Map;

/**
 * Same bar policy as lib/scheduler/rotation.js#_pick, evaluated on a whole planned queue.
 * Hard: the singer's own playlist order, first appearances of the evening
 * before anyone's return, at most roundCap stage appearances per person in a
 * round, and `spacing` other songs before a person returns when another
 * passage of the round allows it. Medium: once per round (with bonus/malus credits,
 * a bonus's extra passages spread out over the round),
 * nobody sees someone sing twice during their own wait when another allowed
 * passage avoids it (after the table rule in EQUAL and SQRT), first
 * appearances by a cycle of the tables, then first come, first served, and
 * returns by the oldest wait (before the table rule in PEOPLE; in EQUAL and
 * SQRT, first come, first served and the oldest wait only break ties of the
 * table share), no table twice in a row
 * when another can sing, spacing of a returning person, and each table's
 * share of the round. Soft: stability versus the order proposed by the Node
 * process.
 *
 * <p>Nearly all the solver's time is spent here: people and tables get a number
 * once per request, and every pass reuses the same arrays, without allocating.
 * test/java-temoin/.../QueueScoreTemoin.java writes the same rules plainly,
 * with strings and lists, and explains each of them. The offline suite
 * (test/score-temoin.test.js) requires the same score from both on random
 * orders: changing a rule means changing rotation.js, this file and the witness.
 */
public class QueueScore implements EasyScoreCalculator<QueuePlan, HardMediumSoftScore> {
    private static final double EPS = 1e-9;
    private static final int UNKNOWN = -1000;
    private static final int BONUS_SPREAD_MIN_SPACING = 3;
    private static final int[] NONE = new int[0];

    // ---------------------------------------------------------------- the request, read once
    private Map<String, Integer> key;
    private List<Performance> keyList;
    private final Map<Performance, Integer> rank = new IdentityHashMap<>();
    private int n, people, tables;
    private int[] owner, a, b, songIndex, previousIndex;
    private int[][] groups;
    private double[] weight, tableWeight, groupSize;
    private int[] readyAt, added, past, count0, apps0, last0;
    private boolean[] round0, owed0, hasUse0, hasApps0, cycle0;
    private double[] use0;
    private int[][] history0;
    private boolean anyBonus, anyAdded, interleave;
    private int cap, spacing;
    private QueuePlan.Rotation rotation;

    // ---------------------------------------------------------------- the state of one evaluation
    private int[] order, next, cands, open, tier, choices, spacedList, others, alternates, patient, fair, temp, waits, doubles, seen;
    private int[] lastSong, lastSeen, appeared, apps, spread, spreadAt, served, members;
    private boolean[] round, owed, hasUse, hasApps, cycle, isOwner, inTable;
    private double[] use, sum, deficit;
    private int[][] history;
    private long[][] waitKeys;
    private int[] keyAt;
    private int stamp;
    private int[] prior;
    private int nCands, nFresh, roundSize, pos, nHistory, least;
    private int[] freshList;
    // Which list each step of the current passage settled on (one of the arrays above).
    private int[] tierNow, choicesNow, allowed, patientNow, fairNow;
    private boolean byTables, ordered, firstTurn;

    private int person(Map<String, Integer> ids, String name) {
        return ids.computeIfAbsent(name, x -> ids.size());
    }

    private void prepare(QueuePlan plan) {
        key = plan.getPastAppearance();
        keyList = plan.getPerformances();
        List<Performance> all = keyList;
        n = all.size();
        Map<String, Integer> p = new HashMap<>(), g = new HashMap<>();
        rank.clear();
        owner = new int[n]; a = new int[n]; b = new int[n]; songIndex = new int[n]; previousIndex = new int[n];
        groups = new int[n][];
        for (int i = 0; i < n; i++) {
            Performance x = all.get(i);
            rank.put(x, i);
            owner[i] = person(p, x.getOwner());
            a[i] = person(p, x.getSingers().get(0));
            b[i] = x.getSingers().size() > 1 ? person(p, x.getSingers().get(1)) : -1;
            songIndex[i] = x.getOwnerSongIndex();
            previousIndex[i] = x.getPreviousIndex();
            groups[i] = ids(g, x.getGroups());
        }
        Map<String, Integer> roundApps = plan.getRoundApps() == null ? Map.of() : plan.getRoundApps();
        for (String x : roundApps.keySet()) person(p, x);
        people = p.size();
        last0 = ids(g, plan.getLastGroups());
        history0 = new int[plan.getHistory().size()][];
        for (int i = 0; i < history0.length; i++) history0[i] = ids(g, plan.getHistory().get(i));
        for (String x : plan.getFirstCycle()) person(g, x);
        tables = g.size();
        weight = new double[people]; Arrays.fill(weight, 1);
        readyAt = new int[people]; past = new int[people]; count0 = new int[people]; apps0 = new int[people];
        added = new int[people];
        round0 = new boolean[people]; owed0 = new boolean[people]; hasUse0 = new boolean[people]; hasApps0 = new boolean[people];
        use0 = new double[people];
        for (Map.Entry<String, Integer> e : p.entrySet()) {
            String name = e.getKey(); int i = e.getValue();
            weight[i] = plan.getPersonWeights().getOrDefault(name, 1.0);
            readyAt[i] = plan.getReadyAt().getOrDefault(name, UNKNOWN);
            past[i] = plan.getPastAppearance().getOrDefault(name, UNKNOWN);
            count0[i] = plan.getPhysicalCount().getOrDefault(name, 0);
            added[i] = plan.getAddedOrder().getOrDefault(name, 0);
            round0[i] = plan.getRoundPeople().contains(name);
            owed0[i] = plan.getRoundOwed() != null && plan.getRoundOwed().contains(name);
            hasUse0[i] = plan.getRoundUse().containsKey(name);
            use0[i] = plan.getRoundUse().getOrDefault(name, 0.0);
            hasApps0[i] = roundApps.containsKey(name);
            apps0[i] = roundApps.getOrDefault(name, 0);
        }
        tableWeight = new double[tables]; groupSize = new double[tables]; cycle0 = new boolean[tables];
        for (Map.Entry<String, Integer> e : g.entrySet()) {
            tableWeight[e.getValue()] = plan.getTableWeights().getOrDefault(e.getKey(), 1.0);
            groupSize[e.getValue()] = plan.getGroupSizes().getOrDefault(e.getKey(), 0.0);
            cycle0[e.getValue()] = plan.getFirstCycle().contains(e.getKey());
        }
        anyBonus = false;
        for (double w : plan.getPersonWeights().values()) anyBonus |= w > 1 + EPS;
        anyAdded = !plan.getAddedOrder().isEmpty();
        interleave = plan.isInterleaveArrivals();
        cap = plan.getRoundCap(); spacing = plan.getSpacing(); rotation = plan.getRotation();

        order = new int[n]; next = new int[n]; cands = new int[n]; open = new int[n + 1]; tier = new int[n + 1];
        choices = new int[n + 1]; spacedList = new int[n + 1]; others = new int[n + 1]; alternates = new int[n + 1];
        patient = new int[n + 1]; fair = new int[n + 1]; temp = new int[n + 1]; freshList = new int[n + 1];
        waits = new int[n]; doubles = new int[n + 1]; seen = new int[n + 1];
        lastSong = new int[people]; lastSeen = new int[people]; appeared = new int[people]; apps = new int[people];
        spread = new int[n]; spreadAt = new int[n]; served = new int[tables]; members = new int[tables];
        round = new boolean[people]; owed = new boolean[people]; hasUse = new boolean[people]; hasApps = new boolean[people];
        cycle = new boolean[tables]; isOwner = new boolean[people]; inTable = new boolean[tables];
        use = new double[people]; sum = new double[tables]; deficit = new double[tables];
        history = Arrays.copyOf(history0, history0.length + n);
        waitKeys = new long[n][4]; keyAt = new int[n];
        stamp = 0;
    }

    private int[] ids(Map<String, Integer> g, List<String> names) {
        if (names.isEmpty()) return NONE;
        int[] out = new int[names.size()];
        for (int i = 0; i < out.length; i++) out[i] = person(g, names.get(i));
        return out;
    }

    // Lists of titles: [0] is the length, then the titles.
    private static boolean has(int[] list, int c) {
        for (int i = 1, e = list[0]; i <= e; i++) if (list[i] == c) return true;
        return false;
    }
    private static void add(int[] list, int c) { list[++list[0]] = c; }
    private static void copy(int[] from, int[] to) { System.arraycopy(from, 0, to, 0, from[0] + 1); }

    private int size(int c) { return b[c] < 0 ? 1 : 2; }
    private boolean capped(int c) { return cap > 0 && (apps[a[c]] >= cap || (b[c] >= 0 && apps[b[c]] >= cap)); }
    private boolean allIn(int c) { return round[a[c]] && (b[c] < 0 || round[b[c]]); }
    private int fresh(int c) { return (appeared[a[c]] == 0 ? 1 : 0) + (b[c] >= 0 && appeared[b[c]] == 0 ? 1 : 0); }
    private int total(int c) { return appeared[a[c]] + (b[c] >= 0 ? appeared[b[c]] : 0); }
    private int repeats(int c) {
        boolean ownerIn = round[owner[c]];
        int k = 0, p = a[c], q = b[c];
        if (round[p] && (ownerIn || p == owner[c] || apps[p] > 0)) k++;
        if (q >= 0 && round[q] && (ownerIn || q == owner[c] || apps[q] > 0)) k++;
        return k;
    }
    private boolean onPrior(int c) {
        for (int x : groups[c]) for (int y : prior) if (x == y) return true;
        return false;
    }
    private boolean spacedOne(int p) { int last = lastSeen[p]; return !(last > UNKNOWN && pos - last <= spacing); }
    private boolean spaced(int c) { return spacedOne(a[c]) && (b[c] < 0 || spacedOne(b[c])); }
    private boolean sings(int c, int p) { return a[c] == p || b[c] == p; }
    private boolean shares(int c, int d) { return sings(d, a[c]) || (b[c] >= 0 && sings(d, b[c])); }
    private boolean offTable(int[] list) {
        for (int i = 1; i <= list[0]; i++) if (!onPrior(list[i])) return true;
        return false;
    }

    private void firstAppearances(int[] list, int[] out) {
        out[0] = 0;
        for (int i = 1; i <= list[0]; i++) if (fresh(list[i]) == size(list[i])) add(out, list[i]);
        if (out[0] > 0) return;
        int least = Integer.MAX_VALUE;
        for (int i = 1; i <= list[0]; i++) if (fresh(list[i]) > 0) least = Math.min(least, total(list[i]));
        for (int i = 1; i <= list[0]; i++) if (fresh(list[i]) > 0 && total(list[i]) == least) add(out, list[i]);
        if (out[0] == 0) copy(list, out);
    }

    private void keep(int[] list, int kept) { if (kept > 0) list[0] = kept; }

    // Owed people first, then once per round, then without the passages a bonus
    // spread holds back; each filter is dropped when it would leave nothing.
    private void choose(int[] list, int[] out) {
        copy(list, out);
        int k = 0;
        for (int i = 1; i <= out[0]; i++) {
            int c = out[i];
            if ((owed[a[c]] && !round[a[c]]) || (b[c] >= 0 && owed[b[c]] && !round[b[c]])) out[++k] = c;
        }
        keep(out, k);
        k = 0;
        for (int i = 1; i <= out[0]; i++) if (repeats(out[i]) == 0) out[++k] = out[i];
        if (k > 0) out[0] = k;
        else {
            int fewest = Integer.MAX_VALUE;
            for (int i = 1; i <= out[0]; i++) { int r = repeats(out[i]); if (r < size(out[i])) fewest = Math.min(fewest, r); }
            for (int i = 1; i <= out[0]; i++) { int r = repeats(out[i]); if (r < size(out[i]) && r == fewest) out[++k] = out[i]; }
            keep(out, k);
        }
        if (!anyBonus) return;
        k = 0;
        for (int i = 1; i <= out[0]; i++) if (spreadOf(out[i]) != 1) out[++k] = out[i];
        keep(out, k);
    }

    // Bonus spread: 1, held back for now; 2, pressed (no room left); 0, neither.
    private int spreadOf(int held) {
        if (spreadAt[held] == stamp) return spread[held];
        spreadAt[held] = stamp;
        return spread[held] = spreadNow(held);
    }
    private int spreadNow(int held) {
        int singer = owner[held];
        double w = weight[singer];
        int last = lastSeen[singer];
        if (w <= 1 + EPS || last <= UNKNOWN || round[singer]) return 0;
        if (pos - last >= roundSize / w - EPS) return 0;
        int apart = 0, invited = 0;
        for (int i = 0; i < nFresh; i++) {
            int other = freshList[i];
            if (other == held) continue;
            if (!shares(other, held)) apart++;
            else if (sings(other, singer) && singer != owner[other]) invited++;
        }
        int left = (int) Math.ceil((1 - (hasUse[singer] ? use[singer] : 0.0)) * w - EPS) + invited;
        return apart > (left > 1 ? left * Math.max(BONUS_SPREAD_MIN_SPACING, spacing) : 0) ? 1 : 2;
    }

    // Patience: last appearance that people waiting would see twice.
    private int lastSungOne(int c, int p, boolean carried) {
        if (p < 0 || appeared[p] == 0) return UNKNOWN;
        int last = lastSeen[p];
        if ((weight[p] > 1 + EPS || (carried && p != owner[c])) && pos - last >= 3) return UNKNOWN;
        return Math.max(UNKNOWN, last);
    }
    private int lastSung(int c) {
        boolean carried = b[c] >= 0 && weight[owner[c]] > 1 + EPS && pos - lastSeen[owner[c]] >= 3;
        return Math.max(lastSungOne(c, a[c], carried), lastSungOne(c, b[c], carried));
    }
    private int against(int p, int when) {
        return p >= 0 && weight[p] >= 1 - EPS && Math.max(lastSeen[p], readyAt[p]) < when && isOwner[p] ? 1 : 0;
    }
    // Protected people (sorted wait starts) who would see a singer of `c` twice.
    private int doubled(int c, int when, int nWaits) {
        if (when <= UNKNOWN) return 0;
        int lo = 0, hi = nWaits;
        while (lo < hi) { int mid = (lo + hi) >>> 1; if (waits[mid] < when) lo = mid + 1; else hi = mid; }
        return lo - against(a[c], when) - against(b[c], when);
    }

    // When the wait of the owner of `c` started; compared in order.
    private long[] waitKey(int c) {
        long[] k = waitKeys[c];
        if (keyAt[c] == stamp) return k;
        keyAt[c] = stamp;
        int p = owner[c], last = lastSeen[p], start = Math.max(last, readyAt[p]);
        double w = weight[p];
        long since = start * 1000L;
        if (w > 1 + EPS && last > UNKNOWN) {
            double weighted = pos - (pos - start) * w;
            if (anyBonus && spreadOf(c) == 2) weighted = Math.min(weighted, pos - roundSize);
            since = Math.round(weighted * 1000);
        }
        double top = Math.max(1, weight[a[c]]);
        if (b[c] >= 0) top = Math.max(top, weight[b[c]]);
        k[0] = w < 1 - EPS ? 1 : 0; k[1] = since; k[2] = -Math.round(top * 1000); k[3] = last >= 0 ? Long.MAX_VALUE : added[p];
        return k;
    }
    private boolean restedBonus(int c) {
        int last = lastSeen[owner[c]];
        return weight[owner[c]] > 1 + EPS && (last <= UNKNOWN || pos - last >= 3);
    }
    private double need(int c) {
        double best = Double.NEGATIVE_INFINITY;
        for (int g : groups[c]) best = Math.max(best, deficit[g]);
        return best;
    }

    // Round credits: a bonus passage costs less than one, a malus or a borrowed one more.
    private void useRound(int p, boolean borrowed) {
        double cost = 1 / weight[p];
        if (Math.abs(cost - 1) < EPS && !borrowed && round[p]) return;
        boolean already = borrowed && round[p];
        if (Math.abs(cost - 1) < EPS && !hasUse[p] && !already) { round[p] = true; return; }
        double used = (hasUse[p] ? use[p] : (already ? 1.0 : 0.0)) + cost;
        hasUse[p] = true; use[p] = used;
        if (used >= 1 - EPS) round[p] = true;
    }
    private void resetRound() {
        Arrays.fill(round, false);
        for (int p = 0; p < people; p++) {
            if (!hasUse[p]) continue;
            double left = use[p] - 1;
            if (left <= EPS) { hasUse[p] = false; use[p] = 0; }
            else { use[p] = left; if (left >= 1 - EPS) round[p] = true; }
        }
    }
    private boolean roundOver() {
        for (int i = 0; i < nCands; i++) if (!capped(cands[i]) && !allIn(cands[i])) return false;
        return true;
    }
    private void sang(int p, int c, boolean borrowed) {
        lastSeen[p] = pos; appeared[p]++; apps[p]++; hasApps[p] = true; owed[p] = false;
        useRound(p, borrowed && p == owner[c]);
    }

    @Override
    public HardMediumSoftScore calculateScore(QueuePlan plan) {
        if (plan.getLines() == null || plan.getLines().isEmpty()) return HardMediumSoftScore.ZERO;
        QueueLine line = plan.getLines().get(0);
        if (key != plan.getPastAppearance() || keyList != plan.getPerformances()) prepare(plan);
        final int size = start(line.getPerformances()), pinnedUntil = line.getPinnedUntil();
        long hard = 0, medium = 0, soft = 0;
        // One short method per step: Java compiles them early, even on a slow machine.
        for (pos = 0; pos < size; pos++) {
            stamp++;
            final int current = order[pos], who = owner[current];
            if (lastSong[who] != Integer.MIN_VALUE && lastSong[who] >= songIndex[current]) hard--;
            lastSong[who] = songIndex[current];
            final boolean pinned = pos < pinnedUntil;

            openRound();
            openTitles();
            fairChoices();
            interleave();
            patience();
            fairest();

            boolean earliest = has(fairNow, current), isPatient = has(patientNow, current);
            if (!pinned && !has(allowed, current)) {
                if (!has(tierNow, current)) hard--;
                else if (!has(choicesNow, current)) medium -= 5_000;
                // Otherwise only the streak was avoidable: counted below.
            } else if (!pinned && !isPatient) {
                medium -= 4_000L + Math.min(900L, 100L * Math.max(0, doubles[indexOf(allowed, current)] - least - 1));
            } else if (!pinned && !earliest) medium -= 3_000;

            boolean overlapsPrevious = onPrior(current);
            if (overlapsPrevious && avoidable(earliest)) medium -= 1_500;
            medium -= tooSoon(a[current]) + (b[current] >= 0 ? tooSoon(b[current]) : 0);
            medium -= tableShare(current, earliest, ordered && byTables && !pinned && isPatient, overlapsPrevious);
            soft -= (long) Math.abs(pos - previousIndex[current]) * (previousIndex[current] < 5 ? 10 : 3);
            advance(current);
        }
        return HardMediumSoftScore.of(hard, medium, soft);
    }

    // Everything back to the request; returns the number of titles.
    private int start(List<Performance> performances) {
        final int size = performances.size();
        for (int i = 0; i < size; i++) order[i] = rank.get(performances.get(i));
        // The candidates: each owner's first title; `next` links to their following one.
        Arrays.fill(lastSong, -1);
        for (int i = size - 1; i >= 0; i--) { int o = owner[order[i]]; next[i] = lastSong[o]; lastSong[o] = i; }
        nCands = 0;
        Arrays.fill(isOwner, false);
        for (int i = 0; i < size; i++) {
            int o = owner[order[i]];
            if (lastSong[o] == i) { cands[nCands++] = order[i]; isOwner[o] = true; }
        }
        Arrays.fill(lastSong, Integer.MIN_VALUE);
        System.arraycopy(past, 0, lastSeen, 0, people);
        System.arraycopy(count0, 0, appeared, 0, people);
        System.arraycopy(apps0, 0, apps, 0, people);
        System.arraycopy(hasApps0, 0, hasApps, 0, people);
        System.arraycopy(round0, 0, round, 0, people);
        System.arraycopy(owed0, 0, owed, 0, people);
        System.arraycopy(hasUse0, 0, hasUse, 0, people);
        System.arraycopy(use0, 0, use, 0, people);
        System.arraycopy(cycle0, 0, cycle, 0, tables);
        nHistory = history0.length;
        prior = last0;
        byTables = rotation != QueuePlan.Rotation.PEOPLE;
        return size;
    }

    // The round ends when nothing else can sing in it: who is left without a
    // passage is owed one. A new cycle of the tables starts the same way.
    private void openRound() {
        if (roundOver()) {
            Arrays.fill(owed, false);
            for (int i = 0; i < nCands; i++) {
                int c = cands[i];
                if (!round[a[c]]) owed[a[c]] = true;
                if (b[c] >= 0 && !round[b[c]]) owed[b[c]] = true;
            }
            int resets = 0;
            do { resetRound(); Arrays.fill(apps, 0); Arrays.fill(hasApps, false); resets++; } while (resets < 4 && roundOver());
        }
        boolean turned = true;
        for (int i = 0; i < nCands && turned; i++) {
            int c = cands[i];
            if (fresh(c) == size(c) && !cycle[groups[c][0]]) turned = false;
        }
        if (turned) Arrays.fill(cycle, false);
    }

    // Titles under the round cap, and what the bonus spread needs to know.
    private void openTitles() {
        open[0] = 0;
        for (int i = 0; i < nCands; i++) if (!capped(cands[i])) add(open, cands[i]);
        if (open[0] == 0) for (int i = 0; i < nCands; i++) add(open, cands[i]);
        roundSize = 0;
        if (!anyBonus) return;
        nFresh = 0;
        for (int i = 1; i <= open[0]; i++) if (repeats(open[i]) == 0) freshList[nFresh++] = open[i];
        roundSize = nCands;
        for (int p = 0; p < people; p++) if (hasApps[p] && !isOwner[p]) roundSize++;
    }

    // First appearances, once per round, then spacing, which never hands the
    // mic back to the last table.
    private void fairChoices() {
        tierNow = tier;
        choicesNow = choices;
        firstAppearances(open, tier);
        choose(tier, choices);
        if (spacing <= 0) return;
        spacedList[0] = 0;
        for (int i = 1; i <= choices[0]; i++) if (spaced(choices[i])) add(spacedList, choices[i]);
        int[] spacedTier = tier;
        if (spacedList[0] == 0) {
            others[0] = 0;
            for (int i = 1; i <= open[0]; i++) { int c = open[i]; if (spaced(c) && repeats(c) < size(c)) add(others, c); }
            if (others[0] > 0) {
                firstAppearances(others, temp);
                spacedTier = temp;
                choose(temp, spacedList);
            }
        }
        if (spacedList[0] > 0 && (offTable(spacedList) || !offTable(choices))) { choicesNow = spacedList; tierNow = spacedTier; }
    }

    // A table that arrives at once is interleaved with people who have not
    // sung since any waiting person started waiting.
    private void interleave() {
        alternates[0] = 0;
        if (interleave && prior.length > 0 && !offTable(choicesNow)) {
            for (int i = 1; i <= open[0]; i++) {
                int c = open[i];
                if (onPrior(c) || has(choicesNow, c)) continue;
                if (alternate(a[c], c) && (b[c] < 0 || alternate(b[c], c))) add(alternates, c);
            }
        }
        allowed = alternates[0] == 0 ? choicesNow : alternates;
    }

    // The allowed passages that make the fewest waiting people see someone
    // sing twice; by tables, only among the other tables.
    private void patience() {
        patientNow = allowed;
        least = 0;
        if (allowed[0] <= 1) return;
        boolean anySeen = false;
        for (int k = 1; k <= allowed[0]; k++) { seen[k] = lastSung(allowed[k]); anySeen |= seen[k] > UNKNOWN; }
        if (!anySeen) return;
        int nWaits = 0;
        for (int i = 0; i < nCands; i++) {
            int p = owner[cands[i]];
            if (weight[p] >= 1 - EPS) waits[nWaits++] = Math.max(lastSeen[p], readyAt[p]);
        }
        Arrays.sort(waits, 0, nWaits);
        int fewest = Integer.MAX_VALUE, most = Integer.MIN_VALUE;
        for (int k = 1; k <= allowed[0]; k++) {
            int d = doubles[k] = doubled(allowed[k], seen[k], nWaits);
            fewest = Math.min(fewest, d); most = Math.max(most, d);
        }
        if (most <= fewest) return;
        boolean anyOff = byTables && offTable(allowed);
        least = Integer.MAX_VALUE;
        for (int k = 1; k <= allowed[0]; k++) if (!anyOff || !onPrior(allowed[k])) least = Math.min(least, doubles[k]);
        patient[0] = 0;
        for (int k = 1; k <= allowed[0]; k++) if ((anyOff && onPrior(allowed[k])) || doubles[k] == least) add(patient, allowed[k]);
        patientNow = patient;
    }

    // PEOPLE: among the patient passages, first come, first served by a cycle
    // of the tables, or the oldest wait. By tables, these only break ties
    // (tableShare).
    private void fairest() {
        ordered = patientNow[0] > 1 && anyAdded;
        firstTurn = ordered;
        for (int i = 1; i <= patientNow[0] && firstTurn; i++) firstTurn = fresh(patientNow[i]) == size(patientNow[i]);
        fairNow = patientNow;
        if (!ordered || byTables) return;
        fair[0] = 0;
        if (firstTurn) {
            boolean outside = false;
            int first = Integer.MAX_VALUE;
            for (int i = 1; i <= patientNow[0]; i++) outside |= !cycle[groups[patientNow[i]][0]];
            for (int i = 1; i <= patientNow[0]; i++) {
                int c = patientNow[i];
                if (!outside || !cycle[groups[c][0]]) first = Math.min(first, added[owner[c]]);
            }
            for (int i = 1; i <= patientNow[0]; i++) {
                int c = patientNow[i];
                if ((!outside || !cycle[groups[c][0]]) && added[owner[c]] == first) add(fair, c);
            }
        } else {
            long[] oldest = null;
            for (int i = 1; i <= patientNow[0]; i++) {
                long[] k = waitKey(patientNow[i]);
                if (oldest == null || Arrays.compare(k, oldest) < 0) oldest = k;
            }
            for (int i = 1; i <= patientNow[0]; i++) {
                int c = patientNow[i];
                if (Arrays.compare(waitKey(c), oldest) == 0 || restedBonus(c)) add(fair, c);
            }
        }
        fairNow = fair;
    }

    // Another table could sing: among the earliest when they decide, else among all.
    private boolean avoidable(boolean earliest) {
        if (earliest && fairNow != patientNow) return offTable(fairNow);
        for (int i = 0; i < nCands; i++) if (!onPrior(cands[i])) return true;
        return false;
    }

    // Each table's share of the round, then the ties it leaves (by tables).
    private long tableShare(int current, boolean earliest, boolean ties, boolean overlapsPrevious) {
        Arrays.fill(sum, 0); Arrays.fill(members, 0); Arrays.fill(inTable, false); Arrays.fill(served, 0);
        for (int i = 0; i < nCands; i++) {
            int[] g = groups[cands[i]];
            sum[g[0]] += weight[owner[cands[i]]]; members[g[0]]++;
            for (int x : g) inTable[x] = true;
        }
        double total = 0;
        for (int g = 0; g < tables; g++) {
            if (!inTable[g]) continue;
            sum[g] = members[g] == 0 ? 0 : switch (rotation) {
                case PEOPLE -> sum[g];
                case SQRT -> Math.sqrt(Math.max(sum[g], groupSize[g]));
                case EQUAL -> tableWeight[g];
            };
            total += sum[g];
        }
        int recent = Math.min(nHistory, Math.max(4, nCands));
        for (int i = nHistory - recent; i < nHistory; i++) {
            int[] h = history[i];
            for (int k = 0; k < h.length; k++) if (k == 0 || h[k] != h[0]) served[h[k]]++;
        }
        for (int g = 0; g < tables; g++) if (inTable[g]) deficit[g] = total > EPS ? (recent + 1) * sum[g] / total - served[g] : -served[g];
        double best = Double.NEGATIVE_INFINITY, picked = need(current);
        int[] compared = earliest ? fairNow : patientNow;
        for (int i = 1; i <= compared[0]; i++) best = Math.max(best, need(compared[i]));
        // EPS: a half point stays one whatever the order the weights were added
        // in, so the score never hangs on the last bit of a sum of bonuses.
        long cost = best > picked + EPS ? Math.round((best - picked) * 150 + EPS) : 0;
        if (!ties) return cost;
        int who = owner[current];
        for (int i = 1; i <= patientNow[0]; i++) {
            int c = patientNow[i];
            boolean before = firstTurn ? added[owner[c]] < added[who] : Arrays.compare(waitKey(c), waitKey(current)) < 0;
            if (before && Math.abs(need(c) - picked) <= EPS && (overlapsPrevious || !onPrior(c))) return cost + 200;
        }
        return cost;
    }

    // The passage takes place: cycle, round, history, then the owner's next title.
    private void advance(int current) {
        boolean borrowed = has(alternates, current);
        if (fresh(current) == size(current)) {
            for (int g : groups[current]) cycle[g] = true;
            boolean over = true;
            for (int i = 0; i < nCands && over; i++) {
                int c = cands[i];
                if (fresh(c) != size(c) || c == current || shares(c, current)) continue;
                if (!cycle[groups[c][0]]) over = false;
            }
            if (over) Arrays.fill(cycle, false);
        }
        sang(a[current], current, borrowed);
        if (b[current] >= 0) sang(b[current], current, borrowed);
        history[nHistory++] = groups[current];
        prior = groups[current];
        int at = 0;
        while (cands[at] != current) at++;
        if (next[pos] >= 0) cands[at] = order[next[pos]];
        else { cands[at] = cands[--nCands]; isOwner[owner[current]] = false; }
    }

    private static int indexOf(int[] list, int c) {
        int at = 1;
        while (list[at] != c) at++;
        return at;
    }

    private long tooSoon(int p) {
        int last = lastSeen[p];
        if (last > UNKNOWN) { int d = Math.max(0, 4 - (pos - last)); return (long) d * d * 180; }
        return appeared[p] == 0 && pos > 0 ? pos * 8L : 0;
    }

    // Interleaving: `p` has not sung since any other waiting person started waiting.
    private boolean alternate(int p, int c) {
        int when = lastSeen[p];
        if (appeared[p] == 0 || when <= UNKNOWN) return false;
        for (int i = 0; i < nCands; i++) {
            int o = owner[cands[i]];
            if (!sings(c, o) && when > Math.max(lastSeen[o], readyAt[o])) return false;
        }
        return true;
    }
}
