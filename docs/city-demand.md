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

- Chicago gets 120 orders an hour, one every 30 s on average, the rate every place had before.
- No place gets fewer than 4 an hour, one every 15 minutes.
- The first order comes after 6 s everywhere, so a visitor sees one.
- Places without a population keep the old streams: the camp, the other regions and sites loaded from files.

## Population

P is the population within the city limits from GeoNames cities15000 (`assets/places.json`, CC BY 4.0). Every request carries it as `population`, read through one accessor in `scripts/places.js`. A generated place takes it from its own row. A mapped city takes the row with its name, or one of its aliases, whose latitude band lies within 3° of the map's centre, the same match `cityRequest` uses.

City limits make Miami, Boston and San Francisco look small and count the rural counties of Shanghai and Beijing. The population within about 15 km of the centre is chosen instead and waits for the GeoNames file. It comes as a second figure per row, read by that accessor only; the city-limits figure stays, because it also shapes the generated scenery and decides which city a name leads to. `DEMAND.reference.population` must then be Chicago's new figure; a test checks that the two agree.

## The two streams

The express stream draws its next order after `every · (0.6 + 0.8·U)` seconds with `every = 3600 / orders per hour`. In Chicago that is the old 30 s, so the same seed gives the same orders as before.

The stream for rovers and walkers pauses 20 to 60 s between orders. In places slower than Chicago the pause grows by 120 / orders per hour; in faster places it stays as it is.

That stream drops any order that no rover or walker can deliver on time, and offers nothing while none is free. In the recordings of 2026-12-17 it offered about 8 orders an hour in Chicago and Tokyo whatever its pause. That is a separate matter and is not changed here.

## Open express orders

Where a place has a population, as many express orders may be open, waiting or in the air, as the fleet has drones, and no more. Places without one keep the old limit of 3. Before, the limit was 3: the recordings of 2026-12-17 show it held for 90 to 98% of every run while the six drones were busy only 25 to 49% of the time, so it, not the drones, set what was delivered. Drones on a charger still count. A run with this limit is still to be made: Chicago and Tokyo, seeds 2 and 3, 5,000 s, before and after, giving deliveries per hour, late orders per 100, waits over 60 s, share of time busy and lowest charge.

## Known faults in place names

- "Ibaraki" offers "Suginami, Ibaraki, JP" first: GeoNames files Suginami, a ward of Tokyo, under Ibaraki prefecture (JP.14), so it counts as that prefecture's largest city. Mito is.
- "Canterbury" leads to Christchurch, New Zealand: Canterbury, England has fewer than 100,000 people and Christchurch, the largest city of the Canterbury region, is more than four times larger, so the region wins.
