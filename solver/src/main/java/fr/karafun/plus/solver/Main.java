package fr.karafun.plus.solver;

import ai.timefold.solver.core.api.score.HardMediumSoftScore;
import ai.timefold.solver.core.api.solver.SolutionManager;
import ai.timefold.solver.core.api.solver.Solver;
import ai.timefold.solver.core.api.solver.SolverFactory;
import ai.timefold.solver.core.config.solver.SolverConfig;
import ai.timefold.solver.core.config.solver.termination.TerminationConfig;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.io.BufferedReader;
import java.io.InputStreamReader;
import java.io.OutputStreamWriter;
import java.io.PrintWriter;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.HashMap;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.BlockingQueue;
import java.util.concurrent.ConcurrentHashMap;
import java.util.concurrent.Executors;
import java.util.concurrent.LinkedBlockingQueue;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;

/**
 * Long-lived local JSON-lines worker. It never opens a network port. A newer
 * request interrupts the running search (terminateEarly) instead of forcing
 * Node to restart the JVM, so the solver stays warm during the evening.
 */
public final class Main {
    private static final ObjectMapper JSON = new ObjectMapper();
    private static final int DEFAULT_BUDGET_MS = 3_000;
    private static final String EOF = new String("EOF");
    private static final int MAX_RANDOM_SEED = 1_000;
    private static final int MAX_MOVE_LIMIT = 1_000_000;
    private static final Map<String, SolverFactory<QueuePlan>> FACTORIES = new ConcurrentHashMap<>();
    /**
     * Veille de la recherche en cours : tant qu'une demande plus récente attend,
     * l'arrêt est redemandé. Timefold efface au début de solve() un arrêt reçu
     * juste avant (resetTerminateEarly), et le fil de lecture peut avoir lu la
     * recherche active avant qu'elle le soit : sans veille, la recherche périmée
     * courait alors tout son budget avant la réponse à la nouvelle demande.
     */
    private static final ScheduledExecutorService WATCH = Executors.newSingleThreadScheduledExecutor(task -> {
        Thread thread = new Thread(task, "karafun-solver-watch");
        thread.setDaemon(true);
        return thread;
    });
    private static final long WATCH_MS = 5;

    /**
     * La graine 0 garde la recherche reproductible par défaut. Les passes
     * d'optimisation continue en changent pour explorer d'autres voisinages
     * au lieu de refaire la même recherche sur une file inchangée.
     * La recherche s'arrête au nombre de mouvements demandé (0 : aucun), le
     * même sur toute machine ; le budget de temps reste le plafond d'une
     * machine trop lente pour y arriver. Une limite de mouvements écrite dans
     * solverConfig.xml (rejeu des soirées) passe devant celle de la demande.
     */
    private static SolverFactory<QueuePlan> factoryFor(int budgetMs, int moveLimit, long randomSeed) {
        // La limite de mouvements suit la taille de la file : garde-fou mémoire.
        if (FACTORIES.size() >= 16) FACTORIES.clear();
        return FACTORIES.computeIfAbsent(budgetMs + "/" + moveLimit + "/" + randomSeed, key -> {
            SolverConfig config = SolverConfig.createFromXmlResource("solverConfig.xml");
            TerminationConfig termination = config.getTerminationConfig();
            termination.setMillisecondsSpentLimit((long) budgetMs);
            if (moveLimit > 0 && termination.getMoveCountLimit() == null) termination.setMoveCountLimit((long) moveLimit);
            if (randomSeed != 0) config.setRandomSeed(randomSeed);
            return SolverFactory.create(config);
        });
    }

    private Main() { }

    private static List<String> strings(JsonNode node) {
        List<String> values = new ArrayList<>();
        if (node == null || !node.isArray()) return values;
        for (JsonNode item : node) if (item.isTextual()) values.add(item.asText());
        return values;
    }

    private static Map<String, Integer> integers(JsonNode node) {
        Map<String, Integer> values = new HashMap<>();
        if (node == null || !node.isObject()) return values;
        node.properties().forEach(entry -> {
            if (entry.getValue().canConvertToInt()) {
                values.put(entry.getKey(), entry.getValue().asInt());
            }
        });
        return values;
    }

    private static Map<String, Double> doubles(JsonNode node, double min, double max) {
        Map<String, Double> values = new HashMap<>();
        if (node == null || !node.isObject()) return values;
        node.properties().forEach(entry -> {
            if (entry.getValue().isNumber()) {
                double value = entry.getValue().asDouble();
                if (value < min || value > max) throw new IllegalArgumentException("Pondération invalide");
                values.put(entry.getKey(), value);
            }
        });
        return values;
    }

    private static List<List<String>> history(JsonNode node) {
        List<List<String>> values = new ArrayList<>();
        if (node == null || !node.isArray()) return values;
        for (JsonNode item : node) {
            List<String> groups = strings(item);
            if (!groups.isEmpty()) values.add(groups);
        }
        return values.subList(Math.max(0, values.size() - 200), values.size());
    }

    private static QueuePlan.Rotation rotation(JsonNode input) {
        String value = input.path("rotation").asText("");
        if (value.isEmpty()) {
            // Anciennes requêtes : deux booléens.
            if (!input.path("tableRotation").asBoolean(false)) return QueuePlan.Rotation.PEOPLE;
            return input.path("weightedTables").asBoolean(false) ? QueuePlan.Rotation.SQRT : QueuePlan.Rotation.EQUAL;
        }
        return switch (value) {
            case "people" -> QueuePlan.Rotation.PEOPLE;
            case "equal" -> QueuePlan.Rotation.EQUAL;
            case "sqrt" -> QueuePlan.Rotation.SQRT;
            default -> throw new IllegalArgumentException("Mode de rotation inconnu");
        };
    }

    private static Map<String, Object> solve(JsonNode input, AtomicReference<Solver<QueuePlan>> active,
            BooleanSupplier superseded) {
        long start = System.nanoTime();
        int budgetMs = input.path("budgetMs").asInt(DEFAULT_BUDGET_MS);
        if (budgetMs < 100 || budgetMs > 30_000) {
            throw new IllegalArgumentException("Budget de calcul invalide");
        }
        // Absent chez un ancien client : le temps seul arrête la recherche.
        int moveLimit = input.path("moveLimit").asInt(0);
        if (moveLimit < 0 || moveLimit > MAX_MOVE_LIMIT) throw new IllegalArgumentException("Limite de mouvements invalide");
        long randomSeed = input.path("randomSeed").asLong(0);
        if (randomSeed < 0 || randomSeed > MAX_RANDOM_SEED) {
            throw new IllegalArgumentException("Graine de recherche invalide");
        }
        String requestId = input.path("requestId").asText("");
        List<Performance> performances = new ArrayList<>();
        Set<String> songIds = new HashSet<>();
        JsonNode rows = input.path("performances");
        if (!rows.isArray() || rows.size() > 200) throw new IllegalArgumentException("1 à 200 chansons requises");
        for (JsonNode row : rows) {
            String id = row.path("id").asText("");
            String owner = row.path("owner").asText("");
            List<String> singers = strings(row.path("singers"));
            List<String> groups = strings(row.path("groups"));
            if (id.isEmpty() || owner.isEmpty() || !songIds.add(id) || singers.isEmpty() ||
                    singers.size() > 2 || groups.isEmpty()) {
                throw new IllegalArgumentException("Chanson ou duo invalide");
            }
            performances.add(new Performance(id, owner, row.path("ownerSongIndex").asInt(0),
                    singers, groups, row.path("previousIndex").asInt(0)));
        }
        int pinned = input.path("pinnedUntil").asInt(0);
        if (pinned < 0 || pinned > performances.size()) throw new IllegalArgumentException("Préfixe figé invalide");
        // L'ordre reçu est celui que Node applique déjà : la recherche part de là
        // et ne propose un changement que s'il améliore le score.
        QueueLine line = new QueueLine(performances, pinned);
        // Absents chez un ancien client : plafond et espacement désactivés.
        int roundCap = input.path("roundCap").asInt(0), spacing = input.path("spacing").asInt(0);
        if (roundCap < 0 || roundCap > 10 || spacing < 0 || spacing > 10) {
            throw new IllegalArgumentException("Plafond ou espacement invalide");
        }
        QueuePlan plan = new QueuePlan(performances, line,
                integers(input.path("pastAppearance")), integers(input.path("physicalCount")),
                integers(input.path("readyAt")), strings(input.path("lastGroups")),
                new HashSet<>(strings(input.path("roundPeople"))),
                doubles(input.path("roundUse"), 0, 10), integers(input.path("roundApps")),
                new HashSet<>(strings(input.path("roundOwed"))), roundCap, spacing,
                doubles(input.path("personWeights"), 0.1, 10),
                doubles(input.path("tableWeights"), 0.1, 10), history(input.path("history")),
                rotation(input), input.path("interleaveArrivals").asBoolean(true));
        // Absent chez un ancien client : la taille d'une table est alors ses chanteurs prêts.
        plan.setGroupSizes(doubles(input.path("groupSizes"), 0, 1000));
        // Rang du début d'attente de chaque auteur (rotation.js#_waitSince : fin de son
        // dernier passage ou heure de sa demande, la plus tardive). Absent chez un ancien
        // client : ni premier ajouté premier servi pour les premiers passages, ni plus
        // ancienne attente pour départager les retours.
        plan.setAddedOrder(integers(input.path("addedOrder")));
        // Absent chez un ancien client : le cycle des premiers passages part vide.
        plan.setFirstCycle(new HashSet<>(strings(input.path("firstCycle"))));
        SolverFactory<QueuePlan> factory = factoryFor(budgetMs, moveLimit, randomSeed);
        SolutionManager<QueuePlan, HardMediumSoftScore> manager = SolutionManager.create(factory);
        HardMediumSoftScore seedScore = manager.update(plan);
        if (seedScore.hardScore() < 0) {
            // Ordre reçu inadmissible (appel direct, ancien client) : repartir
            // d'un ordre qui respecte déjà listes personnelles et premiers passages.
            line.setPerformances(new ArrayList<>(FairSeed.build(performances, pinned,
                    plan.getPhysicalCount(), plan.getPastAppearance(), plan.getLastGroups())));
            seedScore = manager.update(plan);
        }
        Solver<QueuePlan> solver = factory.buildSolver();
        active.set(solver);
        QueuePlan solution;
        ScheduledFuture<?> watch = null;
        try {
            // Demande plus récente déjà là (arrivée pendant la préparation) :
            // inutile de chercher, l'ordre reçu est rendu (et ignoré par Node).
            if (superseded.getAsBoolean()) {
                solution = plan;
            } else {
                watch = WATCH.scheduleWithFixedDelay(() -> {
                    if (superseded.getAsBoolean()) solver.terminateEarly();
                }, WATCH_MS, WATCH_MS, TimeUnit.MILLISECONDS);
                solution = solver.solve(plan);
            }
        } finally {
            if (watch != null) watch.cancel(false);
            active.set(null);
        }
        if (solution.getScore() == null || solution.getScore().hardScore() < 0 &&
                solution.getScore().compareTo(seedScore) <= 0) {
            throw new IllegalStateException("Aucun ordre admissible");
        }
        List<String> order = solution.getLines().get(0).getPerformances().stream()
                .map(Performance::getId).toList();
        Map<String, Object> response = new LinkedHashMap<>();
        response.put("requestId", requestId);
        response.put("order", order);
        response.put("score", solution.getScore().toString());
        response.put("seedScore", seedScore == null ? null : seedScore.toString());
        response.put("improved", seedScore != null && solution.getScore().compareTo(seedScore) > 0);
        response.put("elapsedMs", (System.nanoTime() - start) / 1_000_000);
        return response;
    }

    public static void main(String[] args) throws Exception {
        BlockingQueue<String> inbox = new LinkedBlockingQueue<>();
        AtomicReference<Solver<QueuePlan>> active = new AtomicReference<>();
        Thread reader = new Thread(() -> {
            try (BufferedReader input = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
                for (String line; (line = input.readLine()) != null;) {
                    // Un état plus récent de la file rend la recherche en cours inutile.
                    // Elle est lue avant de déposer la ligne : après, le fil principal
                    // peut déjà chercher pour cette ligne, et c'est elle qui serait
                    // coupée (ordre de départ rendu sans recherche).
                    Solver<QueuePlan> running = active.get();
                    inbox.put(line);
                    if (running != null) running.terminateEarly();
                }
            } catch (Exception error) {
                System.err.println("Timefold: lecture interrompue " + error);
            } finally {
                inbox.offer(EOF);
            }
        }, "karafun-solver-input");
        reader.setDaemon(true);
        reader.start();
        try (PrintWriter output = new PrintWriter(new OutputStreamWriter(System.out, StandardCharsets.UTF_8), true)) {
            while (true) {
                String line = inbox.take();
                if (line == EOF) break;
                boolean closing = false;
                for (String newer; (newer = inbox.poll()) != null;) {
                    if (newer == EOF) { closing = true; break; }
                    line = newer; // seule la demande la plus récente compte
                }
                String requestId = "";
                try {
                    if (line.length() > 512_000) throw new IllegalArgumentException("Requête trop grande");
                    JsonNode request = JSON.readTree(line);
                    requestId = request.path("requestId").asText("");
                    // Demande plus récente en attente ; la fin de l'entrée n'en est pas une
                    // (appel ponctuel : la dernière demande doit être cherchée).
                    output.println(JSON.writeValueAsString(solve(request, active, () -> {
                        String head = inbox.peek();
                        return head != null && head != EOF;
                    })));
                } catch (Exception error) {
                    Map<String, Object> failed = Map.of("requestId", requestId,
                            "error", error.getClass().getSimpleName() + ": " + String.valueOf(error.getMessage()));
                    output.println(JSON.writeValueAsString(failed));
                    System.err.println("Timefold: " + error);
                }
                output.flush();
                if (closing) break;
            }
        }
    }
}
