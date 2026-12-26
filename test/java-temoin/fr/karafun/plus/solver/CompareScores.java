package fr.karafun.plus.solver;

import ai.timefold.solver.core.api.solver.Solver;
import com.fasterxml.jackson.databind.JsonNode;
import com.fasterxml.jackson.databind.ObjectMapper;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Random;
import java.util.concurrent.atomic.AtomicReference;
import java.util.function.BooleanSupplier;

/**
 * Témoin du score : QueueScore (l'application) rend-il exactement le score de
 * QueueScoreTemoin (les mêmes règles, écrites simplement) ?
 * Une demande par ligne (JSON envoyé au solveur), des ordres au hasard pour
 * chacune : petites différences avec l'ordre reçu, puis mélanges entiers.
 * Arguments : fichier, ordres par demande.
 */
public final class CompareScores {
    private static QueuePlan last;
    /** Reçoit le plan lu par Main, sans rien calculer. */
    public static final class Capture extends QueueScore {
        @Override public ai.timefold.solver.core.api.score.HardMediumSoftScore calculateScore(QueuePlan plan) {
            last = plan;
            return super.calculateScore(plan);
        }
    }
    public static void main(String[] args) throws Exception {
        var solve = Main.class.getDeclaredMethod("solve", JsonNode.class, AtomicReference.class, BooleanSupplier.class);
        solve.setAccessible(true);
        ObjectMapper json = new ObjectMapper();
        QueueScoreTemoin slow = new QueueScoreTemoin();
        QueueScore fast = new QueueScore();
        Random random = new Random(20261226);
        int each = Integer.parseInt(args[1]);
        long same = 0, different = 0, slowNs = 0, fastNs = 0;
        for (String row : Files.readAllLines(Path.of(args[0]))) {
            if (row.isBlank()) continue;
            JsonNode node = json.readTree(row);
            // `superseded` : Main lit la demande et note l'ordre reçu, sans chercher.
            // Un ordre reçu inadmissible y est refusé : le plan est lu quand même.
            try {
                solve.invoke(null, node.has("d") ? node.get("d") : node, new AtomicReference<Solver<QueuePlan>>(), (BooleanSupplier) () -> true);
            } catch (java.lang.reflect.InvocationTargetException refused) {
                if (!(refused.getCause() instanceof IllegalStateException)) throw refused;
            }
            QueuePlan plan = last;
            QueueLine line = plan.getLines().get(0);
            List<Performance> start = new ArrayList<>(line.getPerformances());
            for (int k = 0; k < each; k++) {
                List<Performance> order = new ArrayList<>(start);
                if (k % 3 == 2) Collections.shuffle(order, random);
                else for (int m = 0; m < k % 7; m++) order.add(random.nextInt(order.size()), order.remove(random.nextInt(order.size())));
                line.setPerformances(order);
                long t0 = System.nanoTime();
                var a = slow.calculateScore(plan);
                long t1 = System.nanoTime();
                var b = fast.calculateScore(plan);
                fastNs += System.nanoTime() - t1; slowNs += t1 - t0;
                if (a.equals(b)) same++;
                else if (different++ < 5) System.out.println("DIFFÉRENT " + (node.has("soiree") ? node.get("soiree") : "") + " " + order.size() + " titres : " + a + " / " + b);
            }
            line.setPerformances(start);
        }
        System.out.println(same + " scores identiques, " + different + " différents ; " + slowNs / (same + different) + " ns contre " + fastNs / (same + different) + " ns par ordre");
        System.exit(different == 0 ? 0 : 1);
    }
}
