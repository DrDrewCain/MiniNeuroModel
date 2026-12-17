# Orders per place

`scripts/demand.js` sets how often a place asks for deliveries. Both order streams, the express stream for drones and the slower stream for rovers and walkers, take their pace from one function:

    orders per hour = max(4, 120 · (P / P_Chicago)^1.17)

| Place | Population P | Orders per hour |
|---|---|---|
| Tokyo | 9,733,276 | 546 |
| Chicago | 2,664,452 | 120 |
| Sioux Falls | 171,544 | 4.8 |
| Rapid City | 73,569 | 4 (the floor) |
| Mitchell, South Dakota | 15,669 | 4 (the floor) |

## Source

Zhang et al., "Cyber Food Swamps", arXiv 2409.16601: daily O2O food delivery orders in 283 Chinese cities grow as city population to the power 1.17 ± 0.10, in 2018 data. The population comes from the China City Statistical Yearbook, 2019 edition; the paper does not say whether that is the whole prefecture or the urban districts.

So the exponent describes food, in China, in 2018, against city population. The simulator applies it to parcels in every country.

## Our assumptions

- Chicago is the reference at 120 orders an hour, one every 30 s on average, the rate every place had before. That is more than six drones can serve: the stream draws at that rate only while fewer than three orders are open, so Chicago is offered fewer.
- No place gets fewer than 4 an hour, one every 15 minutes.
- The first order comes after 6 s everywhere, so a visitor sees one.
- Places without a population keep the old streams: the camp, the other regions and sites loaded from files.

## Population

P is the population within the city limits from GeoNames cities15000 (`assets/places.json`, CC BY 4.0). Every request carries it as `population`, read through one accessor in `scripts/places.js`. A generated place takes it from its own row. A mapped city takes the row with its name, or one of its aliases, whose latitude band lies within 3° of the map's centre, the same match `cityRequest` uses.

City limits make Miami, Boston and San Francisco look small and count the rural counties of Shanghai and Beijing. The population within about 15 km of the centre is chosen instead and waits for the GeoNames file. It comes as a second figure per row, read by that accessor only; the city-limits figure stays, because it also shapes the generated scenery and decides which city a name leads to. `DEMAND.reference.population` must then be Chicago's new figure; a test checks that the two agree.

## The two streams

The express stream draws its next order after `every · (0.6 + 0.8·U)` seconds with `every = 3600 / orders per hour`. In Chicago that is the old 30 s, so the same seed gives the same orders as before.

The stream for rovers and walkers pauses 20 to 60 s between orders. In places slower than Chicago the pause grows by 120 / orders per hour; in faster places it stays as it is.

That stream drops any order that no rover or walker can deliver on time, and offers nothing while none is free. In the recordings of 2026-12-17, made before the new flight physics, it offered about 8 orders an hour in Chicago and Tokyo whatever its pause. That is a separate matter and is not changed here; the runs below have no rovers or walkers.

## Open express orders

At most three express orders are open, waiting or in the air, in every place, as before. Drones on a charger still count.

While three are open the stream draws nothing; the order it would have drawn comes once an order closes. Chicago's rate is more than six drones can serve, so the orders above what they carry are never drawn: in the runs below Chicago saw 28 to 43 deliveries an hour, not 120. Nothing piles up and the page shows no trace of the orders that were not drawn.

As many open orders as the fleet has drones was tried and dropped: the drones delivered more, but it broke the fleet's marks, as the runs below show.

## Measured with the new flight physics

Runs of 2026-12-17 on the release 82dc87d with this work merged: 5,000 s each, six drones, six looks in each 4 ms planning slice, and a seeded weather that changes every 900 s. "3 open" is this work as it is; "6 open" is the limit of as many open orders as drones, dropped. In Chicago, 3 open gives exactly the release's run.

| Run | Open | Offered an hour | Delivered an hour | On time | Drones delivering | Lowest charge in the air | Longest stand in the air with a parcel |
|---|---|---|---|---|---|---|---|
| Chicago, seed 2 | 3 | 44.6 | 42.5 | 86% | 47% | 17.1% | none over 60 s |
| | 6 | 54.7 | 50.4 | 57% | 82% | 13.1% | 139 s |
| Chicago, seed 3 | 3 | 30.2 | 28.1 | 80% | 42% | 14.7% | none over 60 s |
| | 6 | 54.0 | 49.7 | 48% | 70% | 10.4% | 593 s |
| Tokyo, seed 2 | 3 | 60.5 | 58.3 | 98% | 50% | 17.4% | 69 s |
| | 6 | 87.1 | 82.8 | 80% | 86% | 14.3% | none over 60 s |
| Tokyo, seed 3 | 3 | 54.0 | 51.8 | 96% | 39% | 20.3% | none over 60 s |
| | 6 | 61.9 | 57.6 | 61% | 66% | 13.0% | 77 s |
| Vaduz, 5,197 people | 3 or 6 | 4.3 | 4.3 | 100% | 0.4% | 12.7% | none over 60 s |

Six drones deliver at most about 50 orders an hour in Chicago, not 120. Of the 167 orders a 5,000 s run asks for at 120 an hour, 42 to 76 are drawn; in Tokyo, 75 to 121 of 759.

With 3 open the limit was reached 97 to 99% of the time while at most three of the six drones could carry, so it, not the drones, set what was delivered. With 6 open the drones delivered 11 to 77% more and were busy 66 to 86% of the time, but fewer orders came on time, a drone stood in the air with a parcel for up to 593 s, and in Chicago seed 3 two drones on their way to a charger fell to 10.4% and 11.5%, below the 12% reserve. The fleet's own rows give the causes: during the 593 s stand the drone's way could not be found within the planning limit, and then no separated route was found from where it stood; the two drones were called to charge at 27% and 26% and took 310 to 320 s to reach a charger while the wind aloft was above the drones' 12 m/s rating.

A drone that charges with a parcel aboard stays on the charger until it is nearly full again: 1,935 s in Chicago seed 2 with 6 open, and 2,186 s in Chicago seed 3 on the release itself.

In Vaduz an order comes every 15 minutes or so. Between orders the drones survey, and the page says so, for example "Surveying · Crossing · Pass 234 · 411 checks · D1 D2 D3 D4 D5 charging". Surveying runs their charge down to the reserve with or without this work: the release's run reaches 12.5% in the air there.

## Known faults in place names

- "Ibaraki" offers "Suginami, Ibaraki, JP" first: GeoNames files Suginami, a ward of Tokyo, under Ibaraki prefecture (JP.14), so it counts as that prefecture's largest city. Mito is.
- "Canterbury" leads to Christchurch, New Zealand: Canterbury, England has fewer than 100,000 people and Christchurch, the largest city of the Canterbury region, is more than four times larger, so the region wins.
