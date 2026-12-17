# Drone energy, charging and wind

`scripts/energy.js` prices and spends drone battery. `scripts/wind_field.js` supplies the wind each drone flies in.

Both work in metres, seconds, kilograms and watts. They convert scene units only at the edge, using `site.city?.scale`:

| Site kind | Metres per scene unit |
|---|---|
| Mapped cities | 4 (scale 0.25) |
| Generated sites | 1 |

Every public function is tested to give the same answer, for the same real situation, at both scales. The one exception is the queue allowance, which follows charger models drawn in scene units.

## Power

Electrical power is

    P = (T·λ + s·T^1.5/√(2ρA)·(1 + K·(V_edge/V_tip)²)) / η_m,    V_tip = √(T / (ρ·A·C_T))

| Symbol | Meaning |
|---|---|
| T | Thrust: the vector sum of weight and drag along the airspeed |
| λ | Total inflow from Glauert's momentum theory, so T·λ is induced, drag and climb power |
| A | Rotor disc area |
| ρ | Air density, from ISO 2533 pressure at the air temperature |
| s | Profile share |
| η_m | Motor and controller efficiency |

Sources:
- Stolaroff et al., Nature Communications 9:409 (2018), eqs 1–8.
- Leishman, *Principles of Helicopter Aerodynamics* (2006).

The airspeed is the drone's ground velocity minus the wind. The ground velocity is capped at the top speed, 23 m/s.

**A descent earns no credit.** It costs what level flight at the same horizontal airspeed costs. See the calibration record below for why.

The same power formula prices routes and spends charge. When charge is spent, the formula has no term for speeding up or braking: only the airspeed of each moment counts.

### Sourced constants (not fitted)

**C_T = 0.0111.** This is the mean of the four quadcopters in Russell et al., *Wind Tunnel and Hover Performance Test Results for Multicopter UAS Vehicles*, NASA Ames (2016), Tables 1–2. Those tables give thrust, diameter and measured hover rpm; the range is 0.0098 to 0.0129. The DJI E800 page (KV 350, 2100 g per rotor at 25 V) is consistent with it.

**K = 4.65.** This comes from a secondary source: the Hong Kong Polytechnic University rotorcraft forward-flight module, which follows Leishman (2006) and Bramwell. No readable primary source was found. Refitting with 4.5 or 4.7 moves no fitted value by more than 0.003.

### Calibration on real flights

The data are Rodrigues, T. A. et al., *Data Collected with Package Delivery Quadcopter Drone*, Carnegie Mellon University KiltHub (2020), doi:10.1184/R1/12683453, CC BY 4.0. The raw files are not committed.

- `scripts/flight_summary.py` reduces the flights to `assets/flights/cmu_m100_summary.json`.
- `scripts/energy_flights.mjs` fits the model and writes `assets/flights/m100_calibration.json`: constants, quoted results, sensitivity and the record.
- The airframe anemometer reads high. Airspeed is therefore taken as (reading − 1.772)/0.937. Those coefficients come from cruise legs, where head and tail wind cancel.
- The Matrice 100 flew at 3.68 kg (Rodrigues et al., Scientific Data 8:155, 2021), on a 650 mm wheelbase with 13 × 4.5 inch propellers (DJI's Matrice 100 support page).

**Fitted values (DJI Matrice 100, training half):**

| Parameter | Value |
|---|---|
| Drag area | 0.1242 m² |
| Profile share | 0.66 |
| Motor efficiency | 0.853 |

**The number to quote** is the five-fold result over all 200 flights, split by flight:

| Measure | Predicted / measured |
|---|---|
| Energy per flight, median | 1.001 |
| Energy per flight, mean absolute error | 1.9% |
| Slow level phase, median | 0.993 |
| Level phase, median | 0.993 |
| Climbing phase, median | 0.993 |
| Descending phase, median | 1.021 |

The fitted values per fold were:
- drag area 0.128–0.132 m²
- profile share 0.60–0.65
- motor efficiency 0.825–0.848

### Record

- The first form put momentum theory in descent. It failed its own pre-registered rule: motor efficiency fitted at 1.005, outside 0.65–0.90, although totals and phases passed.
- Fitting on subsets showed the cause:
  - level and climb alone give 0.863;
  - level and descent give 1.66.
- The data's descents run at 1–2 m/s, a fifth to a third of the hover inflow. That is where momentum theory is known to fail (vortex ring and turbulent wake states).
- The descent rule was changed after seeing why.
- The held-out half had been looked at several times before the form was settled. That is why the five-fold result is quoted.

### The Matrice 350 RTK

The fleet's quad is the M350. Source: https://enterprise.dji.com/matrice-350-rtk/specs.

| Figure | Value |
|---|---|
| Mass | 6.47 kg |
| Maximum take-off mass | 9.2 kg |
| Payload limit | 2.7 kg |
| Battery | 2 × TB65 = 526.4 Wh |
| Top speed | 23 m/s |
| Maximum pitch | 30° |
| Climb and descent, at most | 6 and 5 m/s |
| Rated wind | 12 m/s |
| Operating temperature | −20 to 50 °C |
| Propellers | 21 inch, read from the 2110s name; the page does not print it |

It carries the M100 rotor terms without refitting.

**Drag area.** The M100 drag area did not carry over. Scaled by wheelbase squared, it gives 0.236 m² and 50° of pitch at 23 m/s. The CMU airframe carried an anemometer pole, a payload carrier and a 1.1 kg computer and sensor stack. The M350 drag area, 0.113 m², is therefore set from its published 30° at 23 m/s.

**Endurance check.** With nothing refitted, the model gives:
- 55.8 min at 8 m/s, against a published 55 min. DJI states that figure as without payload, in still air, to 0%.
- 47.5 min in hover.

DJI publishes no M350 endurance with a payload, so the loaded aircraft is untested.

**Climb.** Measured climbs reach 2.8 m/s.
- Fixed-pitch rotors speed up in a faster climb. A blade-element estimate puts the extra power at 18–30% of climb power at 5 m/s.
- That same estimate over-predicts the measured 2.6 m/s climbs by 7–11 points.
- DJI publishes no blade pitch, solidity or lift slope.

So the effect is left out, and fast climbs may be optimistic. A 187 m climb at 5 m/s uses about 1.8% of a pack, so the effect is at most about 0.5% of a pack.

### Flight limits

| Limit | Value | Source |
|---|---|---|
| Cruise | 15 m/s | A parameter, under the 23 m/s top speed |
| Climb | 5 m/s | Under DJI's 6 m/s |
| Descent | 4 m/s | Under DJI's 5 m/s |
| Speeding up | 4 m/s² | The 30° pitch limit allows g·tan 30° = 5.7 m/s²; the rest is left for wind |
| Braking | 5 m/s² | The same 5.7 m/s² |

The route prices keep their own copy of these limits. Today it agrees with the fleet's shared limits.

## The wind

`createWindField({site, seed, heightAt})` gives a wind vector from position, time, the air block, a seed and the site's obstacles. It is deterministic. It costs 0.012 ms per frame for six drones in Chicago.

| Ingredient | Source |
|---|---|
| Station | Open-Meteo `wind_speed_10m` and `wind_gusts_10m`, read as the WMO-No. 8 standard exposure (10 m over open ground) |
| Profile | EN 1991-1-4 §4.3.2, log law; Table 4.1, category II for generated sites and IV for mapped cities |
| Turbulence | §4.4 sigma, constant with height, scaled so that the station gust is the mean plus 3.5 sigma (§4.5) |
| Gusts | Shinozuka–Deodatis spectral sum of eight cosines from the Annex B spectrum, as frozen turbulence carried at a fixed 10 m/s |
| Shelter | Annex A.5 displacement height from the obstacles upwind |

EN 1991-1-4 was read from secondary copies, not the standard itself. The first branch of A.5 is confirmed in A. Palmeri's Loughborough lecture slides.

**Wind by height.** The mean wind at height z is k_r·ln(max(z, z_min)/z0)·v_b.
- The basic wind v_b is the station's 10 m reading divided by the open-ground factor at 10 m: 0.19·ln(10/0.05) = 1.007.
- k_r = 0.19·(z0/0.05)^0.07.

| Terrain | z0 | z_min | k_r | Mean wind against the station reading |
|---|---|---|---|---|
| Generated sites (category II) | 0.05 m | 2 m | 0.190 | 1.00 at 10 m, 1.26 at 40 m, 1.43 at 100 m |
| Mapped cities (category IV) | 1 m | 10 m | 0.234 | 0.54 at 10 m, 1.07 at 100 m, 1.21 at 180 m, 1.46 at 530 m |

**Gusts.**
- The standard deviation of the along-wind gusts is k_r·v_b·k_I, the same at every height.
- k_I is chosen so that the reported gust is the mean plus 3.5 standard deviations.
- k_I is held between 0.25 and 3. Nothing in the code gives a source for those bounds.
- When no gust above the mean is reported, k_I is 1.

The flown wind adds the shelter of obstacles upwind and the spectral gusts. The prices below use the profile's mean wind at the height flown, without shelter, and the gusts' standard deviation.

Not modelled:
- speed-up over roofs and along street canyons;
- lateral and vertical gusts;
- roughness changes between districts.

## Two prices for one route

A route has two energy prices. They answer different questions.

| | Cautious price | Expected price |
|---|---|---|
| Question | Can the drone fly this and still get back to a charger with its reserve? | What will this trip probably use? |
| Used for | The margin, the return to a charger, the queue at a charger, the checks before a typed command and while carrying a parcel | The energy of a bid: the fleet ranks bids with it, chooses between drones and rovers by least watt-hours, and shows it with the trip |
| Detour allowance | 1.25 × the planned distance + 8 m on every leg | None |
| Climb and descent | Flown before and after the cruise, at full climbing and descending power | Flown during the crossing; only the extra climbing power is added |
| Speeding up and braking | An allowance at the higher of cruise power and hovering in the wind, plus the kinetic energy | Their real duration, at the power of their mean speed |
| Winch | Not counted | Hover power for the winch time at each stop where a parcel is handled |
| Return and reserve | Added by the margin | Not added |

Both use the same power formula and the same wind. Each leg meets the mean wind at the height it flies, from the side it really comes. The gusts enter as an expected power over three wind levels: the mean and the mean ± √3 standard deviations, weighted 2/3, 1/6 and 1/6. That is the three-point Gauss–Hermite rule for a normal variable (Abramowitz and Stegun, *Handbook of Mathematical Functions*, 25.4.46).

Both need the payload in kg (0 when empty) and fail loudly without it.

### The cautious price

`legCost(from, to, {payload})` and `pathCost(from, path, {payload})` price a leg as:
- a climb at 5 m/s to the highest obstacle plus 1.2 m, while hovering in the wind;
- a cruise at 15 m/s, over 1.25 × the planned distance + 8 m;
- a descent at 4 m/s;
- a speed-up (4 m/s²) and braking (5 m/s²) allowance. At 15 m/s it is 3.4 s at the higher of cruise power and the power of hovering in the wind, plus the kinetic energy of the drone and its parcel over the motor efficiency.

Over each wind level the cruise is flown at 15 m/s, or slower where a head wind would push the airspeed past 23 m/s. If at any wind level the drone cannot make 1 m/s headway, the leg is unaffordable.

**Ways to a charger are priced head-on.** The return, the hop at a charger's queue and the choice of charger all take the mean wind as a head wind from every side. A drone with a parcel in a wind that turns is therefore never counted on the wind behind it.

**The detour allowance is measured.** The planner already prices waypoints, so the 1.25 was tested for double counting in one simulated hour:
- the fleet flew up to 1.16 × its planned horizontal path in Chicago at the new limits, and 1.08 at the speeds of the time;
- at the camp, priced without the allowance, a delivery spent up to 1.033 × its price.

The allowance stays, pinned by a test.

**What the wind changed.** The first version flew every leg against the peak gust, as a head wind, for the whole leg. Both prices were run on the same 504 trips, in 600-second runs at −2 °C in the camp, Chicago and New York, at calm, 6/10, 8/13 and 10/16 m/s from four directions:
- no trip used more than the present price;
- the price over the use, as a mean:

| Wind | Peak gust as a head wind | Present price |
|---|---|---|
| Calm | 1.91 | 1.91 |
| 6/10 | 3.10 | 2.26 |
| 8/13 | 3.28 | 2.40 |
| 10/16 | 4.05 | 3.04 |

In runs where the wind turned by 180° during the flights, at 8/13 and 10/16 from four starting directions, no parcel was lost and the lowest charge was 14.9%. In runs where the wind rose to 8/13 within a minute while drones carried parcels, from four directions with four seeds each, none of 28 parcels was lost and the lowest charge was 24%.

With the present price, three-hour runs in Chicago and New York from normal starting levels in cold wind went no lower than 13.45%. In 36 runs that started drones low, none went under the 12% reserve; the lowest was 12.38%.

### The expected price

`expectedCost(from, path, {payload, hover})` prices the planned path as it is flown. `hover` is the winch time in seconds at the end of the path. The fleet passes 3.0 s where a parcel is handled: the winch's 1.6 s down and 1.4 s up.

- The cruise follows the planned path piece by piece, with each piece's own wind direction and height. It is flown at 15 m/s, or slower where a head wind would push the airspeed past 23 m/s.
- Speeding up and braking take v/4 + v/5 seconds and are priced at the power of half the speed, in place of the cruise over the same distance. A short path that never reaches cruise is priced at half its peak speed.
- Climbing and crossing happen at once. The climb adds only the extra power of climbing at 5 m/s over level flight. Descending at 4 m/s adds nothing, since a descent earns no credit and costs level power.
- If the vertical time (climb/5 + descent/4) is longer than the crossing, the drone hovers out the difference.
- The winch time is priced at hover power at the stop.
- No detour allowance, no 8 m, no return, no reserve and no kinetic energy, because charge spent has none.

Nothing in it is fitted to recorded trips.

**Against the energy used.** These are delivered drone trips in hour-long simulated runs at −2 °C, seed 3, from four directions, plus 90-minute runs in Tokyo (seeds 4 and 5 calm, seed 4 at 8/13 from four directions):

| Place | Wind | Trips | Expected / used, mean | Sum expected / sum used | Spread (sd) | 5th to 95th percentile |
|---|---|---|---|---|---|---|
| Camp | below 4 m/s | 363 | 0.915 | 0.914 | 0.041 | 0.83 to 0.97 |
| Camp | 6/10 | 484 | 0.926 | 0.926 | 0.044 | 0.84 to 0.99 |
| Camp | 8/13 | 484 | 0.930 | 0.930 | 0.046 | 0.85 to 1.00 |
| Chicago | below 4 m/s | 134 | 1.025 | 1.028 | 0.181 | 0.76 to 1.31 |
| Chicago | 6/10 | 176 | 1.009 | 1.014 | 0.157 | 0.80 to 1.29 |
| Chicago | 8/13 | 180 | 1.028 | 1.032 | 0.161 | 0.78 to 1.31 |
| Tokyo | below 4 m/s | 380 | 0.996 | 0.999 | 0.152 | 0.83 to 1.20 |
| Tokyo | 6/10 | 263 | 0.995 | 0.996 | 0.152 | 0.84 to 1.17 |
| Tokyo | 8/13 | 634 | 1.008 | 1.009 | 0.130 | 0.85 to 1.18 |

- The cautious price over the same trips was 1.5 to 3.0 times the use.
- When the first price, with the peak gust as a head wind, was the bid's energy, recorded trips had shown 2.0 in Chicago, 2.2 in Tokyo and 3.3 at the camp.
- In the review runs of this version, the expected price never exceeded the cautious one, over 45,156 priced legs.

## Rated wind

DJI rates the M350 for a maximum wind of 12 m/s and does not say over what time the figure is averaged.
- Here it is read as the mean wind at the height the drone flies, as the profile gives it, not as a gust.
- A route is refused when that mean is above 12 m/s on any of its legs. Each leg's height is the higher of its two ends or the highest obstacle under it plus 1.2 m.
- The refusal says why, in the form "too windy: [wind] m/s at [height] m, above the 12 m/s the drone is rated for". The margin is then minus infinity.
- An order that no drone may fly waits with that reason and is tried again when the wind falls.

From the profile, the 12 m/s mean is reached in a city at 180 m from a 9.9 m/s station wind, and at 530 m from 8.2 m/s. At a generated site it is reached at 40 m from 9.5 m/s.

## Legs, routes and the reserve

**The return and the reserve.** `returnCost(point, {payload})` is the price of getting from a point onto the nearest charger. It is the leg to its nearest bay plus a queue allowance. The allowance is twice the dearest hop from one of the charger's waiting spots onto one of its bays: one hop for flying to a spot instead of the bay, one for the hop onto the bay once it frees.
- The margin is the charge, less the route's cautious price, `returnCost` at the end, and the 12% reserve.
- A drone is sent to charge once its charge falls to its own `returnCost` plus the reserve.

**Why the allowance.** In the first one-hour camp run one drone reached 11.8%. The trace showed:
- it left for the charger at 12.388%, exactly at the old threshold: 12% plus 0.39% priced to the nearest bay;
- the deck was full, so it flew to a waiting spot, arriving with 12.037% (the leg cost 0.351%, under its price);
- it waited on the ground for 320 s at no cost, so it was not circling;
- when a bay freed, the hop of 2.6 m onto it cost 0.187% (priced at 0.236%), which nothing had counted. It docked at 11.85%.

With the allowance, the lowest charge in every camp and Chicago run, calm and in cold wind, is 12.2% or more. Drones held for a charger hovered for at most 4.25 drone-seconds in an hour, which is landing and take-off.

**Tests for the reserve:**
- Over 24 seeded full-deck cases, the threshold at which a drone is sent leaves its reserve intact through any waiting spot and the dearest hop.
- Over 40 seeded points, `returnCost` covers the leg to any spot plus the hop.
- Over four seeded 40-minute runs of six drones at one four-bay deck, calm and in cold wind and at both scales, no drone goes below the reserve and none is sent to a place another drone holds.

Property test: over 60 seeded scenarios, no drone that passes the margin runs out, and none spends more than the estimate. The scenarios cover:
- station winds up to 12 m/s;
- payloads up to 2.7 kg;
- −20 to 40 °C;
- both scales.

## Charging

| Charger | Supply | Time |
|---|---|---|
| Decks and nests | 220 V | 30 min from 20 to 90%, about 60 min to full |
| Masts | 110 V | 40 and 70 min |
| Swap cabinets | Battery swap | 45 s from landing to take-off |

Sources:
- Charging times: DJI's M350 FAQ, https://enterprise.dji.com/matrice-350-rtk/faq.
- Swap time: DJI Dock 4, https://enterprise-insights.dji.com/blog/dji-dock-4-battery-swapping-dock.

Below 20% a battery charges at its 20 to 90% rate. The rest of the published time goes to 90 to 100%.

A swap gives the fullest set in the cabinet. The old set recharges there at 220 V. A drone heads for the charger that returns it to work soonest, if it can reach it above the reserve.

**Battery and cold.** Usable capacity falls in the cold. That curve is an ESTIMATE. It is anchored on one datasheet figure, EVE ICR18650-26V at ≥70% at −20 °C at 0.5 A. No curve at 1–2 C was found. DJI asks for TB65 batteries above 15 °C before take-off.

| Temperature | −20 °C | −10 °C | 0 °C | 10 °C | 20 °C and above |
|---|---|---|---|---|---|
| Usable share | 0.70 | 0.80 | 0.88 | 0.95 | 1.00 |

**The hold.** `held(i)` is true for a drone on its way to charge, or charging, that has not yet passed 34%. This covers drones sent at the reserve and drones rotating out. `margin` stays the true margin. Dispatch refuses a held drone as "charging, N%".

Without the hold, deliveries kept recalling drones on their way to charge. In the camp hour:

| What was held | Deck only | With a trial swap cabinet |
|---|---|---|
| Nothing | 85 trips to charge, 7 dockings | not run |
| Drones at the reserve only | 48 trips | 47 trips to the cabinet, 5 swaps |
| Drones at the reserve and drones rotating out | 19 trips | 11 trips, 10 swaps |

## What is assumed

These have no published source. They are marked as assumptions in the data:
- **Swap sets.** 7 sets per cabinet. The cabinet model shows 15 battery slots and the M350 flies on two TB65.
- **Full.** Charging stops at 90%, the top of DJI's published 20 to 90% fast window. Above 90% the published times give a quarter of the rate.
- **Reserve.** 12% of the pack is kept after the return to the nearest charger, carried from the old policy.
- **Rotation.** A drone at 34% or less with a free charger may rotate out to charge. It may go to any free swap bay it reaches above the reserve. Onto mains, drones go one at a time, counting only the drones on mains.
- **Rated wind.** The 12 m/s is read as the mean wind at the height flown, as described above.
- **The hold.** A drone sent to charge is offered no work until it has passed 34%.

Two estimates are also marked as such: the cold battery curve above, and the 21 inch propeller read from the M350's propeller name.

## Known limits

**The route goes over; the flight goes around.** Both prices price the planned path, which climbs over towers. The flight planner often goes around them instead, on a longer way.
- In the 90-minute Tokyo runs, ordinary trips flew a median 1.29 times the quoted path's length, and 1.44 at the 90th percentile.
- In the mean the two roughly cancel: the expected price is within 3% of the use in Chicago and Tokyo.
- Per trip they do not, and the expected price's spread of about ±20 to 30% follows the route. Expected over used followed quoted time over flown time with a correlation of 0.98 in Chicago and 0.92 in Tokyo.

**Lanes in Chicago keep the drones down from about 8 to 10 m/s.** Chicago routes fly at about 180 to 530 m, the heights seen in the review runs of this version. There the profile turns a station wind of 9.9 m/s (at 180 m) down to 8.2 m/s (at 530 m) into more than the rated 12 m/s, so the fleet stays on the ground. In a 20-minute run in Chicago at −2 °C:
- calm, 6/10 and 8/13 each delivered 18 orders;
- 10/16 delivered 2.

**Fleet-wide commands are not checked against the wind.** Sending all drones somewhere, home or back to survey does not consult the rated wind. Deliveries and commands to single drones do.

**The flight planner does not look at the wind.** It plans a carrier's track without the wind, and the rated wind is judged only on the straight leg before a route is given or after charging, so a drone already in the air may fly a leg in wind above its rating, and its trip then teaches like any other. Next, the planner is to check the wind along the track it has planned, at its true heights, take a lower way if there is one, and only otherwise wait for the wind, a wait that then counts as wind.

**The winch gap.**
- The winch hovers 3.0 s at each stop where a parcel is handled.
- The expected price counts it. The cautious price and the time quote do not.
- At 15 °C without a parcel this is about 0.1% of a pack per stop, from the 47.5-minute hover endurance.

**Time in the air that no price counts.** Neither price counts waits in the air: a drone waiting for the planner, or for a landing point another drone holds.
- In the 90-minute Tokyo runs, four jobs used more than the cautious price, at 0.65 to 0.83 of their use. Each had one leg with 63 to 177 s of named waits and a median of 117 s of further slow flight, against 13 s on ordinary trips. They landed with 31 to 84%.
- No drone in those runs went below 13.0%, and no delivery failed.
- In the same runs with the summed time quote, no trip used more than the cautious price.
- A trip whose drone hung still while its way was planned still teaches MiniMac today, wait included, so on a slow machine MiniMac learns longer times. That such trips stop teaching is planned.
- 0% in the air is rare now, but not gone. In 200 full runs of Chicago and Tokyo on a simulated slow machine, 2 had a drone at 0% in the air, for 37 s and 43 s. On the 106 of those runs also made with the flight code before this release, it was 1 run against 7. The drone flew on at 0%, which no real drone could. The cause is known for one of the two: the fleet's common plan sent it higher than the price of its way counts.
- A drone whose way to its charger is long to plan gets twice its planning limit at each new search, from the normal 8 million up to 64 million. After that cap it asks again every 60 s with twice the normal limit.
- A drone with no way to its charger can still end at 0% for good. That was not seen in the runs. A landing for that case is being built.

**The expected price at the camp is 7 to 9% low.** The camp's legs are short. Two suspects are unverified:
- the vertical time has no ramps for starting and stopping the climb;
- the crossing starts from rest even when the drone is moving.

**Other limits.**
- The loaded aircraft's endurance is untested; see the M350 above.
- Fast climbs may be optimistic; see Climb.
- The cautious price adds kinetic energy for speeding up, which the spending of charge never takes. That keeps it on the safe side.

## Contract for the fleet

- **Each step:** call `energy.step(poses, dt, {payload, air})`.
  - `payload` is kg per drone.
  - `air` is the sky's air block.
  - Energy then derives each drone's wind from its own wind field. `energy.windAt(i, pose)` returns the same vector, in m/s.
- **Routes:** pass `{payload}` to `pathCost`, `margin` and `expectedCost`: 0 to the pickup, and the parcel's kg for the delivery leg. Pass `hover` to `expectedCost`: the winch time where a parcel is handled.
- **Wind:** `tooWindy(from, path)` gives null or the refusal with its reason. `margin` already refuses such a route.
- **Vehicles:** add `whPerKm: energy.whPerKm` to the fleet vehicles, so dispatch prices watt-hours from the 526.4 Wh pack.
- **Range:** `energy.range` stays in scene units.
- **Held drones:** refuse a drone for any job while `energy.held(i)` is true, and give its reason as "charging, N%".

## A cabinet at generated sites: a choice, not physics

A generated site has one four-bay deck. With real charging times, it holds four drones for about half an hour each.

In one simulated hour at the camp, a trial swap cabinet beside the deck gave:

| Measure | Deck only | Deck and cabinet |
|---|---|---|
| Orders delivered | 121 of 122 | 121 of 122 |
| Drones out of service, mean | 1.6 | 0.2 |
| Drones out of service, peak | 5 | 1 |
| Lowest charge | 12.3% | 33.4% |
| Orders that waited for a drone, calm | 4 | 0 |
| Orders that waited for a drone, cold wind | 8 | 0 |
| Battery per order | 4.7% | 6.2% (more trips to swap) |

At the new limits the figures are within a few tenths: deck only gives 1.6 drones out on average, a lowest charge of 12.4% and 3 orders waiting; with the cabinet, 0.2, 32.7% and 0. Orders delivered did not change, because the order stream's demand (about 122 an hour) is met either way. A busier stream would show the difference.

The cabinet is recommended, but it is not switched on: a generated site gets cabinets only where no deck fits. It should land as its own change.

## One simulated hour when the physics landed, before and after

This is the record of the first change, before the wind-aware prices. The run: six drones, the seeded order stream (seed 5), default starting levels (100% down to 64%), calm air at 15 °C.

- **Before:** the energy code that came before, with the fleet of the time.
- **After (the speeds of the time):** the new energy code with the fleet of the time. Its speeds were 5 units/s cruise and 3 units/s climb: 20 and 12 m/s in Chicago, 5 and 3 m/s on generated sites.
- **After (new limits):** the new energy code with an unfinished fleet at 15 m/s cruise, 5 climb and 4 descent.

The after runs were provisional for two reasons:
- the fleet did not yet pass payloads, so spending was at empty weight;
- routes were priced at 2.7 kg.

Chicago is at 4 m per unit; the generated camp at 1 m per unit.

| Measure | Chicago before | Chicago after (speeds of the time) | Chicago after (new limits) | Camp before | Camp after (speeds of the time) | Camp after (new limits) |
|---|---|---|---|---|---|---|
| Orders delivered in the hour | 95 | 91 | 45 | 121 | 118 | 116 |
| On-time share | 84% | 76% | 91% | 100% | 97.5% | 97.4% |
| Battery per order | 28.5%¹ | 11.5% (60 Wh) | 15.6% (82 Wh) | 15.3%¹ | 4.8% (25 Wh) | 4.8% (25 Wh) |
| Trips to charge / charges finished / swaps | 45 / 26 / –² | 14 / 13 / 13 | 10 / 10 / 10 | 87 / 0 / – | 48 / 0 / 0 | 52 / 0 / 0 |
| Drone-minutes charging | 17.3 | 10.3 | 7.5 | 16.9 | 86.9 | 87.7 |
| Drones out of service, mean / peak | 0.97 / 3 | 1.17 / 3 | 1.51 / 3 | 0.56 / 1 | 1.73 / 6 | 1.78 / 6 |
| Lowest charge reached | 13% | 23% | 14.4% | 14.7% | 11.8%³ | 11.9%³ |
| Orders no drone would take at first / never sent | 6 / 0 | 0 / 0 | 0 / 0 | 0 / 0 | 11 / 0 | 6 / 0 |

¹ Percent of an abstract pack under the old rates. Its Wh were 60 Wh per km on the old range, not a physical figure.

² 18 of the 45 trips went to swap cabinets, which used to "charge" at 9% a second.

³ This was before the reserve counted the hop from a waiting spot; see "The return and the reserve". With the fix, the same camp runs reach 12.3% and 12.4% at the lowest. They make 19 and 20 trips to charge and deliver 121 orders.

**Cold and windy:** 0 °C, wind 8 m/s gusting 13.

| Measure | Chicago, speeds of the time | Chicago, new limits | Camp, speeds of the time |
|---|---|---|---|
| Orders delivered | 54 | 40 | 115 |
| On time | 56% | 83% | 97% |
| Battery per order | 20.8% | 22.5% | 4.85% |
| Orders that first found no drone able to take them | 19 | 9 | 6 |

**Rhythm:**
- **Chicago** has swap cabinets. With them, drones swapped about 2.2 times per drone-hour at the speeds of the time and 1.7 at the new limits, against 4.3 finished charges per drone-hour before. A Chicago drone used 1.2 to 1.7 packs an hour, because the legs climb a median of 187 m.
- **The generated camp** has one 4-bay deck and no cabinet, so a charge takes real time. Drones charged from the reserve to past 34% and were then called back to work. No drone reached 90% within the hour. Drones spent five times as long charging as before, and at the peak all six were out of service at once.
