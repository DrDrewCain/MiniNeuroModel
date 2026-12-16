# MiniMac learns from its own deliveries

Status, 2026-12-16: the learner is written and tested. The offline curves come next. Nothing on the page uses it yet.

Requirement, set by the owner on 2026-12-16: MiniMac learns in real time from what happens to it; no manual training run comes first.

## What it predicts

When an order is offered to a machine, the learner predicts two things for that machine: the seconds from the offer to the delivery, and the energy it uses, in the trip report's units. When the delivery ends, the measured outcome scores the prediction that was made at the offer. Only after that does the learner learn from the outcome.

## Three predictions for the same order

- The route planner's quote, its seconds and energy. It is never an input to a head.
- A head on MiniMac's hidden state, read from a short text of the offer's facts in the page's model worker.
- The same head on the raw numbers of the same facts.

Each head comes in two sets of facts, always reported side by side:

- **Set A, without the planner.** Straight-line metres to the pickup and from the pickup to the drop. Parcel kg. Charge. Wind speed, with its part against the way to the drop and its part across it. Temperature. Rain. Seconds until the order is due.
- **Set B, with the planner's route.** Everything in A, plus the route metres to the pickup and to the drop, the metres climbed and the crossings on the route the planner found.

Neither set holds the quote's seconds or energy, or anything divided by a speed. MiniMac's text holds the same numbers as the raw head, rounded the same way (template version 1). Metres and seconds keep three significant figures, so 640 stays 640 and 1213 becomes 1210. Kilograms and rain keep one decimal. Charge, wind, temperature and crossings are whole numbers. Wind is in metres per second at the reading's height. "Head" is the part of the wind blowing against the way from the pickup to the drop, so a negative head is wind from behind. "Across" is the part at right angles to that way, given without a side.

**Which head decides, fixed before any curve:** MiniMac's hidden state with set A. Raw A, hidden B and raw B are reported beside it and decide nothing. Set B uses the route the planner found, so only set A may be described as working without the planner. If only a set B head beats the quote, that goes to the coordinator and needs a new rule, judged on deliveries after that point.

## The learner

`scripts/live_learner.js` is pure and deterministic, and it has no learning rate.

- Each head is a ridge regression in its dual form. It uses every number it is given, all 896 for MiniMac's hidden state, and solves in the number of lessons, not of inputs. Any vector can be given to a head. Its width is fixed by the first one.
- There is one head per kind, which all machines of that kind feed. Each machine adds its own shift: the mean of its own misses against the kind's head, pulled towards zero by 1, 10 or 100 lessons' worth. A new machine therefore starts as its kind and becomes itself as it delivers.
- Each input is standardized from the lessons in that memory only, never from the offer being predicted and never from later lessons. A column a thousand times larger therefore changes no prediction. A feature that has had the same value in every lesson so far carries no weight, for the lessons and for the offer, until a lesson brings a second value.
- Three memories run side by side: the last 300, 100 and 30 lessons. Within each, the penalty, 0.01, 1 or 100 times the number of varying inputs, is chosen by its leave-one-out error on that memory's lessons. The memories are weighted by their own error over the last 40 lessons, each error scored before the memory learned.
- Before the first lesson of its kind, a head says nothing. Nothing is shown or scored for it.
- At most 300 lessons are kept per kind. When the cap bites, the oldest lesson leaves.
- A head's own score is the error it made at the offer, before it learned from that delivery. Leave-one-out errors only choose a penalty inside one memory; they are never shown on the card and never used by the switch.

## What teaches

A delivery teaches when it was delivered on its first offer and placed automatically (`policy.teaches`). Cancelled, released and re-offered orders do not teach, nor do orders placed by a click. Once the fleet engineer marks it, a delivery during which the fleet was stopped will not teach either. A trip that does not teach is dropped with its stored offer, unlearned.

## What it keeps

The lessons stay on the machine in the browser's IndexedDB, under the place, kind and machine. Each head's lessons also carry what they were learned under: the physics version (the ledger's version), the hash of the model package and the version of the text template with its rounding. Set B also carries the planner's version, because route metres change with new flight paths. If any of these differs, that head's lessons do not load, and it starts afresh. Nobody presses forget: it happens with the version.

## Who decides: the switch (second landing, fixed 2026-12-16, before any data)

- The route planner decides every order until the switch is reached.
- Per kind, the last 40 scored deliveries among offers decided by the quote are compared, again after every 10th delivery of the kind.
- MiniMac's estimate (hidden state, set A) takes the quote's place in choosing the machine when the 95% paired t-interval of (|MiniMac's error| − |the quote's error|), in seconds, lies wholly below zero. That happens by itself, with nobody's release. It goes back at the first check where this is no longer true.
- While MiniMac chooses, one offer in four is still decided by the quote, by a seeded draw that is recorded. Every machine therefore keeps getting lessons at the planner's rate, and the switch is judged only on those offers. A machine whose estimate is too high still learns from them. Its test: a machine biased 300 s high gets no order chosen by MiniMac, and its error still falls within a fixed number of quote-decided offers.
- Safety stays outside the model. MiniMac only ranks bids that the planner has already found feasible. Reserve, payload, no-fly zones and wind stay with the planner's physics.
- Paired replays show that deliveries do not get worse. From the same seeded world at several branch points, one fleet hour runs with the planner deciding and one with MiniMac deciding. Per seed, deliveries, mean seconds, late orders and energy are compared with paired 95% intervals. The interval for deliveries per hour must not fall below zero.
- Once MiniMac chooses, its estimates are inputs of the world. They are taken at whole fleet steps and recorded in a table, as the weather is, so that the page and the recorder stay equal.
- `no_hand_formula.test.mjs` is changed openly in that landing, to say that the model changes only the ranking among feasible bids and that a run with the switch off is unchanged. Until then it says the model changes nothing.

## On the card

The first landing shows set A only: what MiniMac expected, what the planner quoted and what happened. Set B waits until the offer's record carries the planner's legs. The raw head on set A is reported here and kept in the memory, but it is not shown on the card.

What the card says is plain and true, and every claim has a number behind it. For example:

> Learning as it works · 14 deliveries so far
> MiniMac is off by 21 s, the route planner by 48 s
> The route planner still decides

The errors are means over the same recent deliveries for both. If the raw numbers do better than MiniMac's hidden state, the card says so.
