# MiniMac decides

Status, 2026-12-16: plan, nothing here is built. Today the route planner gives out every order. MiniMac reads each order on the page, says what it expects, and learns from the result.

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
5. A pass takes about 1.4 s, so MiniMac reads a few of the offers, not all. How many, and how long an order may wait for it, is set from recorded orders before the code is written. When the time is up, the order goes out on what is known by then, and the record says so.

**When it takes over.** Separately for time and for energy, and for each kind of machine. It is compared with the planner's quote after the planner's usual miss has been taken out, because a quote that is always 40 s short still ranks the drones correctly. The number of deliveries and the interval are fixed once, after two things are known: what the missing seconds consist of, and the learning curves on recorded deliveries. After that they are not moved.

**Whether it was worth it** is judged by what happened and not by the size of its errors: the same world run twice from the same moment, once with each chooser, compared on deliveries, late orders, seconds and energy. If MiniMac's choices are worse, the planner gets the orders back by itself.

## Step two: which path

1. The planner offers two to four routes that can be flown for the same trip, for example over a tower, around it on either side, or along the street. Today it makes one. Sloped flight paths come first.
2. MiniMac expects time and energy for each, and the machine takes the one that meets the goal best. On the way it may choose again when the world has changed.
3. It learns from the route that was flown. A small, recorded share of trips takes another of the safe routes, because a route nobody flies teaches nothing.

Earlier measurements found little to gain from the choice of route: under 0.1% of energy for drones in wind and under 1% of time for rovers. They are to be repeated on what flights really cost, not on quotes, because the quotes are now known to miss about 40 s and some of the climbs. The result is reported whichever way it falls.

## Record

Every decision is kept with its offers, what was expected of each, who chose and why, as described in `docs/thinking.md`. The outcome is added when the trip ends.
