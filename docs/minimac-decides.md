# MiniMac decides

Status, 2026-12-17: the number is built, the choice is not. The route planner still gives out every order. MiniMac reads each order on the page, says what it expects, and learns from the result.

Requirement, set by the owner on 2026-12-16: where what the machine has learned predicts better than the hand-written arithmetic, the learned prediction decides, not a predefined choice or path.

## What decides today

- **Which drone:** `bidWeights` in `scripts/dispatch.js`. Seconds, plus energy times 1.5, climb times 0.3, load times 60 and wind times 2. Somebody typed these numbers. Nothing measured them.
- **Drone, rover or courier:** on time first, then the least energy, both from the planner's own quote.
- **The path of a drone:** one route from `detour()`. There is no second one to choose from.

## What stays written by hand

The goal: be on time, then use the least energy; if nobody can be on time, be as early as possible. The limits: payload, charge reserve, no-fly zones, clearance, wind rating. MiniMac chooses only among offers that keep them.

## Step one: which machine

1. The planner lists the machines that can do the order within the limits. The typed weights no longer rank them.
2. For each of them the learner gives the seconds and the energy it expects. Time decides who is on time, energy decides among those.
3. The estimate joins two learned predictors: one on MiniMac's hidden state, one on the same facts as plain numbers. Each counts by how right it has lately been, measured on deliveries. The card says how much of the estimate came from MiniMac's reading. If that share is small, it is shown as small.
4. The facts include the metres and the climb of the route the machine would take. Straight lines alone cannot tell a flight around a tower from a flight over it.
5. A pass takes 1 to 5 s, so MiniMac reads a few of the offers, not all. An order does not wait for it as long as the planner chooses.

**When it takes over.** Two questions with two separate tests: whose number is believed, and who chooses the machine. The measurements of 2026-12-17 showed that the first does not answer the second. In Tokyo, plain numbers added to the quote cut the error on delivered trips from 55 to 35 s and still picked worse machines: 14 s lost per order, against 2.7 s for the planner.

### The number

Fixed on 2026-12-17, before the recordings on the final physics were read. It is not moved afterwards.

- **Candidate:** the joined estimate of point 3, on the facts that include route metres, climb and crossings. The planner's seconds are not among its inputs.
- **Opponent:** the planner's quote after its usual miss has been taken out. Beating the bare quote is not enough.
- **It opens** when at least 10 deliveries have been scored with both, and over the last 40 of them the mean gain is above zero at the lower end of a one-sided 90% interval. **It closes** when that mean is zero or less.
- **Separately** for each place, each kind of machine, and time and energy.
- **Made narrower on 2026-12-17, after the confirmation:** only deliveries that MiniMac had read before they ended count. A trip that ends before its pass never counts, so trips shorter than a pass are left out. The review found that without this the plain numbers alone could open the test in MiniMac's name while its model was not running. The figures for the cities below do not change, and the camp opens at the same deliveries. Nothing else of the rule was touched.
- **Effect:** the expected time and energy that the page states come from the side that is ahead. The card names the side and shows the error of both. The number does not yet count in who is on time for the dispatch, because that would change the choice.

Recomputed with this opponent on the recordings used for tuning, drones only, mean error in seconds from the eleventh delivery on:

| place and run | planner, usual miss out | joined, behind this test | opened at delivery |
|---|---|---|---|
| Chicago 1 | 29.8 | 28.2 | 84 |
| Chicago 2 | 33.3 | 28.7 | 75 |
| Tokyo 1 | 24.0 | 22.0 | 90 |
| Tokyo 2 and 3 | 32.0, 29.6 | the same | never |
| camp 1 to 4, plain part only | 0.87, 1.12, 1.14, 0.94 | 0.66, 1.12, 0.85, 0.91 | 28, never, 14, 56 |

MiniMac's part for the camp came later: 0.60, 1.15, 0.80 and 0.84 s.

These runs also helped to choose the rule, so they do not confirm it. This did, once, on recordings of the new flight physics made after the rule was fixed:

| place | target | planner, usual miss out | joined, behind this test | opened at delivery |
|---|---|---|---|---|
| camp | time | 0.88 s | 0.58 s | 57 |
| camp | energy | 0.03% | 0.02% | 111 |
| Tokyo | time | 34.5 s | 33.8 s | 64 |
| Tokyo | energy | 1.51% | 1.51% | never |
| Chicago | time | 25.2 s | 23.9 s | 68 |
| Chicago | energy | 1.53% | 1.48% | 63 |

The page's own code, fed with the same recordings, gives the same figures when it gets the same order of events. Two things differ for a visitor. The page has to say its number when a trip starts, while others are still on their way. And where a delivery and the next order fall into the same moment, it has already learned from the delivery. With both, the stated number is 23.7 s off in Chicago and 33.5 s in Tokyo. The planner's number, fixed at the start as well, is 25.1 and 34.8 s off; that is the fair pair. The test opens at 62 in both, and energy in Chicago gains next to nothing (1.52% against 1.53%). The table above stays the confirmation, because its order of events was fixed beforehand.

So the learned number is built. The gains in the cities are small, one run per place is thin, and the Tokyo gain rests on two trips that the planner quoted far too long: struck from the comparison, it is shut again at the end (corrected: an earlier version called them held up, which they were not; they took 3 min 19 s and 2 min 20 s, only their quotes were long). Chicago is thin too: without its three largest gains it still opens in the page's order of events, but not in the order the measurement used. The page runs the same test on every delivery, so it keeps checking itself. Behind the same test, MiniMac's part alone reached 0.60 s in the camp and 24.9 s in Chicago and never opened in Tokyo; the plain part alone never opened in either city.

Whether the training is what helps was tested next, against two opponents that read the same trips without what MiniMac learned: a fixed random map of the trip's 14 plain facts, as wide as MiniMac's state, with five seeds; and MiniMac's untrained copy, with the same shapes, tokenizer and texts and random weights drawn as the model code starts a new model. Each took the place of MiniMac's part in the replay of the same recordings, with the same plain part, test and order of events. The rule was written down before the run: for drone time from the 11th delivery on, in the page's order of events, the trained model helps only if it is better than every opponent in Chicago and in Tokyo, with the 90% interval of its mean gain above zero in both cities. By that rule no difference is shown.

| opponent | Chicago: mean gain, 90% interval | trained ahead | Tokyo: mean gain, 90% interval | trained ahead |
|---|---|---|---|---|
| random map, five seeds | 4.2 s, 1.6 to 6.7 | 5 of 5 | 0.7 s, −2.0 to 3.5 | 4 of 5 |
| untrained MiniMac | 5.2 s, 2.8 to 7.7 | yes | 0.5 s, −2.4 to 3.5 | yes |

The gain is how much further off the opponent's learned number was than MiniMac's, on the same 81 deliveries in Chicago and 106 in Tokyo, averaged over the seeds for the random map. In Chicago the trained model beat all five random maps and its untrained copy; in Tokyo neither difference is shown. The other order of events gives the same picture. The rule asks for both cities because the claim is about the model, not one city, and each city is a single recorded hour; it was not changed after the result, because a rule chosen after seeing the figures can be made to fit them. So this holds for these recordings. In the study on few labels (`docs/latent-few-labels.md`), with other facts and another target, the random map was as good as MiniMac.

### The choice

The page cannot test it. It sees one machine per order, and a choice depends on the differences between the machines of one order. Only a replay shows them: the same world, from the same moment, once with each machine.

Today no learner picks better than the planner beyond chance, in any place. At best a perfect choice would save 0.16 s per order in the camp, 2.7 s in Tokyo and 5.9 s in Chicago, and letting an order wait for MiniMac's reading costs 5 to 9 s. So the planner keeps the choice, and no test is spent on it now.

The test, for when there is a better candidate:
- One candidate, named beforehand, against the pick the planner makes that day. One replay per version of physics, facts and model, no repeats. The learner has had at least 40 deliveries in that place.
- Enough orders for four chances in five to see a real gain of the size expected. At the effects seen so far that is 170 to 430 orders.
- It passes when the time lost per order is lower, with the upper end of the 90% interval below zero and the waiting for MiniMac's reading counted in; late deliveries rise by no more than one in a hundred orders; and the energy of the whole fleet rises by no more than 2%.
- The page reads the result as a fixed fact of its version. If a later version fails, the planner has the choice back.

**What a better candidate needs.** A delivery teaches what the machine that went needed. It says nothing about the machines that stayed, so a learner fed only with deliveries learns orders and not differences. Replays of the same moment do contain the differences. Whether they can teach on the page, at a cost a visitor does not notice, is open.

## Step two: which path

1. The planner offers two to four routes that can be flown for the same trip, for example over a tower, around it on either side, or along the street. Today it makes one. Sloped flight paths come first.
2. MiniMac expects time and energy for each, and the machine takes the one that meets the goal best. On the way it may choose again when the world has changed.
3. It learns from the route that was flown. A small, recorded share of trips takes another of the safe routes, because a route nobody flies teaches nothing.

Earlier measurements found little to gain from the choice of route: under 0.1% of energy for drones in wind and under 1% of time for rovers. They are to be repeated on what flights really cost, not on quotes, because the quotes are now known to miss about 40 s and some of the climbs. The result is reported whichever way it falls.

## Record

Every decision is kept with its offers, what was expected of each, who chose and why, as described in `docs/thinking.md`. The outcome is added when the trip ends.
