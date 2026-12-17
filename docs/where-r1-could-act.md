# Where R1 could change what a machine does

This page is written from the long readout runs (`data/readouts-01-long`), with no new runs.

## What R1 knows

R1 reads the rover's own senses at a moment and the pace known at that moment. It forecasts 1 to 8 s ahead, on 317,198 held-out rows from four cities. Against constant velocity, R1 at 8 s is:
- 56% better on who will be forced to stop (Brier score .043 against .097);
- 71% better on who comes within 1 m (Brier score .021 against .071);
- 56% better on the distance covered (1.63 m against 3.72 m).

The gain holds where something is within 20 m (58% of rows) and on clear pavements.

It does not know:
- **Arrival time.** On seconds to the goal, R1 has 29.4 s mean error against 28.9 s for the plain ridge. Nothing beat the ridge there.
- **What another action would bring.** R1 is trained on the paces the rovers actually chose. It forecasts "if I keep doing what I do", not "if I start now instead of waiting". Every use below that picks between actions therefore needs a paired replay to show the gain. The forecast alone is not proof.

The pace choice (1, 0.5 or 0, every second) had almost no room in Q0, so it is not repeated here.

## The places

| Place | Used there today | What R1 could add | How the gain would be measured |
|---|---|---|---|
| **Arrival time people see** | At the offer: route metres / 1.8 m/s, plus half a red phase per crossing (`routeSummary` in `ground.js`). Nothing updates it on the way. | **None at the offer.** The forecast covers only 8 s, and R1 does not beat the ridge on arrival time. On the way, the 8 s distance forecast could correct the shown remaining time near crowds and crossings. | Each second of held-out episodes, the shown remaining time against the true remaining time: mean error and the share of deliveries late against what was shown. Today's formula is the opponent. This is offline on recorded episodes, with no new decisions. |
| **A safer start into a crossing** | The street life's `mayCross(node, time, need, point)`: is the signal open, and does it leave the time the crossing takes? Then the fixed look-ahead `pathClear`. Nobody asks whether the rover will be stopped half-way or meet a body on the crossing. | Before starting onto a crossing: the chance of a forced stop within 3 s and of a body within 1 m within 3 s. A high forecast means wait for the next phase. | Paired replays (same seeds), with and without the forecast gate. Count the seconds stood on a crossing, the passes within 1 m on crossings, and the delivery seconds lost to the extra waiting. The gate's threshold is picked on training seeds and judged on held-out seeds. It may only add waiting (rule 3: learned parts only tighten safety). |
| **The moment a walker steps aside** | Walkers dodge only once the rover is right in front of them (`dodgeSide` in `city_life.js`). The rover gives way when `pathClear` finds something inside its fixed look-ahead, then waits (`giveWay`). | When R1 forecasts a pass within 1 m in the next 3 to 8 s, the rover slows down earlier. A walker who is already stepping aside then has room, and the rover stops less often. | Paired replays: passes within 1 m per km, the rover's give-way seconds, and hard stops (full speed to zero within 1 s). This is a safety measure first, then time. It may only tighten the hand-written look-ahead, never loosen it. |
| **A rover that is going to be stuck** | A rover is declared stalled after 90 s without progress (`STALL_S`), then it retries every 15 s. | The forced-stop seconds at 8 s, summed while a rover stands, can raise the alarm before 90 s. | On recorded held-out episodes: the time from the real start of each stall to its detection, against false alarms per rover-hour, at matched false-alarm rates. Offline, no new runs. |
| **Which rover takes an order** | The quoted seconds of each rover's route. | **None.** A trip takes minutes and R1 sees 8 s ahead. | — |

## Order, if any of it is built

1. The two offline measurements first: the remaining time on the way, and the stall warning. They need no new decisions and no new simulator runs beyond the recorded ones.
2. Then the crossing gate, then the earlier slowing near walkers. Each comes with paired replays, and each may only add caution.

If none of the four beats today's rule by more than the spread over seeds, R1 stays a forecaster that informs, and no machine decision is changed by it.
