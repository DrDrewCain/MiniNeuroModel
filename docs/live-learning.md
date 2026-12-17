# MiniMac learns from its own deliveries

Status, 2026-12-16: it runs on the simulator page. Every order goes to one forward pass of MiniMac-13, every delivery that may teach is scored and then learned from, and the lessons are kept in the browser. The route planner still gives out every order, and the switch that would let MiniMac choose is not built. The offline curves come next.

Requirement, set by the owner on 2026-12-16: MiniMac learns in real time from what happens to it; no manual training run comes first.

## What it predicts

When an order is offered to a machine, the learner predicts two things for that machine: the seconds the trip will take, and the energy it uses, in the trip report's units. When the delivery ends, the measured outcome scores the prediction that was made before it. Only after that does the learner learn from the outcome.

The raw head predicts at the offer. MiniMac's hidden state comes about a second later, after its pass, and a lesson can land in between: in the recorded hours of the camp that happened to 5 to 7 in 100 answered orders at normal speed and to 8 to 20 in 100 at four times (Chicago, with fewer deliveries, none). So when MiniMac's hidden state comes, the raw head predicts again, and both heads are scored on predictions made with the same lessons. When MiniMac does not answer in time, the raw head's prediction from the offer stands.

### What "seconds" means on each side

Both sides cover the same span, from the fleet's assignment of the order to the delivery, in fleet seconds.

- What it took: the trip report's seconds, counted from the moment the order is assigned to the machine until the parcel is set down. For a drone that is the end of its winch at the drop, which lowers for 1.6 s and rises for 1.4 s; for a rover or walking courier, the end of its unloading. Waiting, speeding up, braking, hovering, winching at the pickup and flying a route the fleet planned again on the way are all inside it.
- The quote for a drone: the planner's route from where the drone is at the assignment, through the pickup, to the drop, as route metres at 5 m/s plus metres climbed at 3 m/s. It leaves out, inside the same span, the winch at both ends (6 s), speeding up and braking, descending, waiting, and any change of plan on the way. So a drone's quote is short by construction. A breakdown of the missing seconds on recorded flights comes with the next landing; the planner's quote is not changed in this one.
- The quote for a rover or walking courier: its route to the pickup and on to the drop at its own pace, with the start from its bay and the loading and unloading in it. The same span.
- Energy is not like for like on the ground: a rover's or walker's quote includes the way back to its bay, while the trip report stops at the drop. A drone's energy quote is the planner's cautious bound, with gusts counted as head wind and detours added.
- How the quote's error is counted: quoted minus taken, in seconds and in energy, for every delivery that teaches. The quote with its usual miss is that error less the mean of the quote's earlier errors for the same kind, nothing before the first. That mean runs over all deliveries of the kind kept in the browser under the same physics version and the same version of the planner's quote, not a window. When either changes, the usual miss starts afresh and no quote error from before the change is counted in a comparison.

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
- At most 300 lessons are learned from per kind. When the cap bites, the oldest lesson leaves the head's memory; a machine's own shift keeps its own last 300.
- A head's own score is the error of the prediction it made before that delivery ended and before it learned from it: at the offer, or, for the raw head, again when MiniMac's hidden state came. Leave-one-out errors only choose a penalty inside one memory; they are never shown on the card and never used by the switch.

## What teaches

A delivery teaches when it was delivered on its first offer and placed automatically (`policy.teaches`). Cancelled, released and re-offered orders do not teach, nor do orders placed by a click. On the page, an order that was open when the fleet was stopped does not teach either, because its seconds include the stop. A trip that does not teach is dropped with its stored offer, unlearned.

## What it keeps

The lessons stay on the machine in the browser's IndexedDB, under the place, and inside it by kind and machine. A mapped city keeps its lessons under its name. A generated site keeps them under its kind (camp, coast or canyon), not its seed, so the lessons from one camp carry over to the next. The machines are the same craft with the same physics in every camp, and set A holds nothing that names a layout: distances, parcel, charge, weather and time until due. A new seed moves the pickups, drops, chargers and trees, which changes the facts of the offers but not what a metre or a headwind costs. A visitor who opens the page without a parameter gets a new seed each time, so keys by seed would mean that nobody ever kept a lesson. Each head's lessons also carry what they were learned under: the physics version (the ledger's version), the hash of the model package and the version of the text template with its rounding. Set B also carries the planner's version, because route metres change with new flight paths. If any of these differs, that head's lessons do not load, and it starts afresh; the card then says that no delivery of that kind has taught MiniMac yet. The quote's usual miss and the quote's errors carry the physics version and the version of the planner's quote in the same way. The place's record keeps the first lesson learned under the current versions, so what started afresh stays afresh at the next reload, while older lessons still on disk wait to be deleted. Nobody presses forget: it happens with the version.

Each delivery that teaches writes one record of that lesson and the place's counts, never the whole memory. The lesson's record holds its outcome, what each memory had predicted for it, the shift it taught its machine, and its scores. The vector MiniMac read for it, 896 numbers kept as 32-bit floats exactly as the model gave them, is stored beside it and deleted in the same write once the lesson leaves the kind's last 300. A lesson's record is deleted once no memory, shift or score window holds it. On load, the records are replayed in order without refitting, and each memory is fitted once, so the learner comes back exactly as it was. In the camp, at its rate of 121 deliveries an hour, this writes 5.8 kB per delivery, 0.70 MB an hour at normal speed and 2.8 MB at four times; saving the whole memory each time had written 2.6 MB per delivery, 317 MB an hour and 1.3 GB at four times. After 440 camp deliveries the place holds 1.6 MB: 439 lessons and the 600 vectors of the last 300 for each head. A browser that kept a record in the older form starts afresh: the store's version was raised.

Each place's record carries a count of writes. A save reads the count and writes the next one in the same IndexedDB transaction, and only if the count is still the one it loaded. With two tabs open on the same place, the first to keep a lesson keeps it. The other tab finds the count changed, keeps learning for its visit, writes nothing more for that place, and its card says "Lessons are kept for this visit only · another tab is keeping this place's lessons". Nothing is wiped. A browser that will not keep anything learns for the visit and says "Lessons are kept for this visit only · this browser does not let the page keep them".

## Who decides

The route planner gives out every order. The switch that would let MiniMac choose the machine is not built. Its rule is being revised and will be fixed once, in docs/minimac-decides.md, after the missing seconds of the drone quote are explained and the learning curves on recorded deliveries are known.

## On the page

- Two workers. The model worker holds the one copy of MiniMac-13 and does nothing but forward passes. The learner worker holds the regressions and the IndexedDB record; it has no model in it. A refit at the 300-lesson cap costs 65 to 105 ms for the 896-number head and about 30 ms for the raw head, so it is kept off the page's thread. The learner worker handles one message at a time, in the order sent, so a delivery that ends while it is refitting waits its turn, and every prediction is still made at its offer and scored before its own lesson.
- The offer is put together from the fleet's dispatch row (machine, where it stands, payload, charge, quote) and the ledger's order event (pickup, drop, due), at the fleet time of the ledger's assignment, with the page's air reading at that moment.
- The line. Orders offered while the model loads wait with their stored facts. One pass runs at a time. The next pass goes to the newest order whose quoted trip will still be under way when the pass ends; only if none is left does an older one go. The line holds at most 24 orders and counts the oldest it lets go. An order delivered before its pass is done counts as not answered and is never filled in afterwards; the raw head still learns from it, MiniMac does not.
- In an hour replayed from the recorded offers and deliveries, with a pass taking 1.0 s or 1.7 s (the two times measured in Chrome), nothing was left out and nothing went out before its pass: Chicago, 46 offers, at normal speed and at four times; the camp, 116 and 122 offers in its first two hours, at normal speed and at four times. Only far faster does it fall behind, and then because the trips get shorter than a pass, not because the line fills: at 16 times, the camp's trips of about 25 s last 1.6 s, so with a 1.7 s pass all 116 went out before their pass; Chicago kept up at 32 times (one late with 1.7 s passes) and lost 12 of 46 at 64 times. The limit of 24 never bit.
- If the model worker stops, a pass fails or runs longer than 30 s, or the server does not answer for a file (no connection, an answer of 500 or more, a download that breaks off), the worker is replaced: at once the first time, then after 10, 20, 40, 80, 160 and 300 s, back to at once after a pass succeeds. Time in a hidden tab does not count towards the 30 s. A request the worker refuses as malformed is dropped and does not restart it. A package that does not match its manifest, a file that is missing (404) or not the size listed, or a package that does not fit in memory, is not retried; the card says so and the simulator goes on. There is never more than one model worker.
- A change of place drops the line, counts it, and loads the new place's lessons. Stop marks the open orders as not teaching.
- An order offered again to another machine belongs to that machine alone. Each offer is known by the order's id and the number of the offer (S12#2 is the second offer of S12). The first offer is dropped from the learner, its place in the line and its pass are counted as withdrawn, and its machine's card no longer shows it. A trip end from the first machine leaves the second offer alone.
- The rule that turns the model off in automated browsers stays. The browser test, `scripts/verify_minimac.cjs`, comes in as a visitor by starting Chrome with `--disable-blink-features=AutomationControlled`.

## On the card

The first landing shows set A only: what MiniMac expected, what the planner quoted and what happened. Set B waits until the offer's record carries the planner's legs. The raw head on set A is kept in the memory; the card names it only when it was closer than MiniMac over the same deliveries.

What the card says is plain and true, and every claim has a number behind it. For example:

> This trip · MiniMac expects 2 min 20 s · the route planner quoted 2 min 21 s
> Last delivery took 2 min 18 s · MiniMac expected 2 min 25 s · the route planner quoted 2 min 21 s
> Learned from 14 drone deliveries, shared by all drones · 4 were D3's own
> Over the last 10 · MiniMac off by 17 s · the route planner by 37 s, or 7 s once its usual miss is added
> The same facts as plain numbers: off by 13 s
> The route planner still gives out the orders

Before the first lesson of a kind it says "No rover delivery has taught MiniMac yet", and, once the pass is done, "MiniMac has read this order but has no rover lessons yet". The errors are mean absolute errors in seconds over the same recent deliveries, at most the last 40 of the kind, for MiniMac, the quote and the quote with its usual miss: only deliveries MiniMac answered in time and that came after the kind's first. The drone quote misses by much the same amount each time, because it leaves parts of the trip out, so the quote with its usual miss is the fair comparison; the bare quote is shown beside it. Orders delivered before MiniMac had read them are counted on the card: "6 of 7 orders answered · 1 was delivered before MiniMac had read it".
