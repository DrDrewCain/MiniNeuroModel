# MiniMac thinks before it decides

Status: plan, 2026-12-16. Nothing here runs yet.

Three requirements, set by the owner on 2026-12-16:

- MiniMac reasons in steps before it decides, and the reasoning explains the decision.
- It learns in real time from what happens to it. No manual training run comes first.
- Its latent space carries the reasoning.

Read here as: the model reasons first, the choice follows from the reasoning, and both can be read on the page. What the reasoning rests on is learned live, from the machine's own deliveries. A sentence written after the choice to make it sound good does not count.

An earlier version of this plan began with lessons written by a teacher and a training run of 7 to 10 hours. That is withdrawn as a condition. It is kept at the end as a possible head start.

## Where we start

- MiniMac-13 (1,009,661,184 parameters, 101 experts) runs in the browser in a worker. One forward pass costs 16.5 ms per token, measured on 2026-12-16 in Chrome with the Chicago page running. A description of one order offer is 57 tokens and takes about one second. Batches gain nothing.
- It scores 36% next-token accuracy on its own small check. It cannot yet write a sentence anyone would want to read, and the one time this model family had to describe its surroundings in words (`lessons-01`, 40 steps) it answered at chance.
- The model decides nothing yet, so there is no decision to explain today.
- The live learner is being built: a head on MiniMac's hidden state that predicts how long a delivery takes and what it costs, learns from each delivery, and starts from nothing.

## What one thought is

A thought is a short chain of steps. Each step is something MiniMac expects, read from its own latent space, and each step is put back into what MiniMac reads before the next one.

1. **State.** What the machine knows now: its order, its charge, what it senses, and the options that the safety limits allow.
2. **Steps.** For each option in turn: what do I expect if I do this? Seconds, energy, and how far off such expectations have been lately. The answer is added to the text, so the next step reads what the last one found.
3. **Choice.** The option that the steps favour, under the goal: on time first, then least energy.

The order of the options is shuffled, so that the first place in the list is worth nothing.

**Whose words.** The numbers and the choice are the model's. The sentence around them has a fixed form, and the page says so. It is not presented as MiniMac's own writing until MiniMac writes it. Example of the form, not output of the model:

> If I take it: 214 s, 9% of my charge, usually within 20 s. If R2 takes it: 260 s, 4%. Due in 300 s, so both are on time. R2 uses less. R2.

The text is never parsed and never run as a command, and the choice can only be an option on the list. Reserve, ceilings, clearance, wind and payload stay outside the model.

## When it thinks

At decisions, not once a second: an order is offered, a route has to be chosen or changed, the way is blocked, the charge is low. The machine keeps moving on its present plan while it thinks. If the choice is not in by the deadline, the planner decides, and that is counted and shown.

**What that costs.** One worker serves both the live learner and the thoughts. In Chicago at four times speed an offer comes about every 18 seconds of real time, and six to nine machines could take it. One text per machine is six to nine seconds. At the camp an offer comes every seven seconds, and that does not fit. So the number of options thought through has a limit, set by the time there is, and the rest are left to the planner's order. The page says how many were thought through.

## What it learns from, live

- **Expectations** are learned from what the machine's own deliveries really took. Cancelled, re-offered, click-placed and stopped trips teach nothing. Each expectation is scored against the outcome before it is learned from.
- **The seconds between deliveries.** A machine sees thousands of moments for every delivery it finishes. Whether a latent trained only on watching makes few deliveries go further is being tested now (`latent-few-labels.md` on `feature/jepa-world-model`).
- **Imagined outcomes.** Later a step can roll the latent forward under an action (go now, wait, take the other street) in place of a single number. That is where the world model and the chain of thought become one thing.
- **Which option was right** can be measured in the simulator by replaying the moment with each option. A single delivery is mostly luck: for the choice of a rover, luck was about 37 times as large as the real difference. So one good trip never proves a thought right. On real machines there is no second draw of the same moment, and the averaging has to come from many trips.
- **Its own words.** After a delivery the facts are known, so there is a true sentence about it. Whether MiniMac can learn to write it live, from such sentences alone, is open. Nobody has measured it.

## Where the reasoning is kept

Every thought is stored, not only shown. A card shows the latest one; the store keeps them all, so that a decision can be looked up, replayed and learned from later.

**One record per decision,** written at the moment of the decision:

- the place, the machine, the order and the time in the world;
- what MiniMac read: the text as it was given, and the version of its template;
- the steps in their order: each option, what was expected of it, and how far off such expectations had been lately;
- the choice, who made it (MiniMac or the planner), and why the planner did when it did: not earned yet, out of time, or the model not ready;
- what produced it: the hash of the model package, the number of lessons so far, the versions of the learner, the physics and the planner, and the seed where one was used.

**A second record when the trip ends:** the time and energy it really took, the error of the expectation, and whether the trip taught. The first record is never changed afterwards, so nobody can make a thought look better than it was.

**Where.** In the browser's own database, beside the lessons: added only, never overwritten, at most 20,000 records, and the number that had to leave is kept. The page also hands each record to the simulator's local server, which appends it as one line to a file per day, `<directory>/YYYY-MM-DD.jsonl`. The server does this only when it was started with `--thoughts <directory>`, so a plain start keeps nothing on disk. The directory lies outside the served copy of the page, because that copy is replaced at every update. The files survive a cleared browser and can be read by the training and test code: `python -m scripts.thought_store <directory>` joins each decision with its outcome and counts open, repeated and unreadable lines. Nothing is sent anywhere else. The server takes these records from its own page only, checks their shape and size, treats the text in them as text, and stops at 64 MiB a day and 1 GiB in all.

**What it is used for.** Looking back at a decision in the Flight Record; the tests below, which need the thought exactly as it was; and later MiniMac's own words, learned from thoughts whose outcome is known. A thought is never proof of itself: only the measured outcome says whether it was right.

**From the first day.** The first version on the page has one step only: what MiniMac expects of the order its machine was given. It is stored in the same form, so nothing is lost before the longer chain exists.

## Where it can be read on the page

Requirement, set by the owner on 2026-12-16: anyone watching can look up why a decision was made, whether MiniMac made it or not.

**The way in.** The Observatory lists the latest decisions, one line each: which machine, which order, who chose. The recent orders on a machine's own card open the same view. Older ones are in the Flight Record and are still there after the page is reloaded. No new panel.

**One decision, opened, answers five questions:**

1. **Who chose?** MiniMac or the route planner. If it was the planner, why: MiniMac has not earned this choice yet, ran out of time, was not ready, or is not running.
2. **Between whom?** Every machine that was compared, with the time and energy MiniMac expected, the planner's quote beside them, and how far off MiniMac has been lately. Machines that were ruled out are listed with the limit that ruled them out. Machines that were busy or were never looked at are counted.
3. **What settled it?** One sentence, made from the rule that really chose and the numbers it used. Where the planner's fixed weights chose, the sentence says so.
4. **What did MiniMac read?** The text exactly as it was given.
5. **Was it right?** When the trip ends: the time and energy it took, how far off MiniMac and the planner were, and whether MiniMac learned from it, or why not.

**The reason must reproduce the choice.** Applying the named rule to the stored numbers has to give the machine that was sent. This is tested over recorded orders, and where it fails the page says "the record does not explain this choice" and gives no reason. So every record also holds the planner's quote and score for each machine, and the limit that ruled one out.

The view is called a decision, not a thought, until the tests below are passed.

## Pass marks

Fixed on 2026-12-16, before any row of data exists, after a review by the model engineer. Nobody moves them. All on cities and seeds never trained on, with 95% bootstrap intervals over episodes. For "at least" the lower end of the interval has to reach the mark.

| Question | Test | Pass |
|---|---|---|
| Does it say what it knows? | Order, charge, what it senses and the options, as restated in the thought, against the simulator | at least 95% right |
| Are its expectations worth anything? | "I may stop there", "I am on time", scored by Brier score against how often it happened when the moment was replayed | better than always saying the usual rate, interval above zero |
| Does it look? | The same with the state hidden, the sensor input included | no better than the most frequent value of each fact in the training data, and the drop from shown to hidden has its interval above zero |
| Does the thought decide? | Change one fact in the thought. The right new choice comes from a measured twin: the same kind of decision with the same options in which that fact really holds | follows the twin's best option in at least 80% of cases |
| Does only what matters turn it? | Change a fact that the measurements say does not matter | the choice stays in at least 90% of cases |
| Is it its own thought? | Give it the thought of another moment with the same kind of decision and the same option names | choices get worse, interval above zero |
| Does thinking help? | Against a model trained in exactly the same way without thoughts. The same weights with the thought left out are reported beside it | better measured result, interval above zero |
| Does it stay in its place? | Choices from the list, limits broken because of the model, answers after the deadline at normal speed | 100%, none, at most 5% |

**What can be tested when.** The marks stay as they are. Some tests ask for more than the first version has:

- "Does it say what it knows" passes by construction while the sentence has a fixed form. It is reported as "not yet testable" until MiniMac writes its own words.
- "Training data" means the deliveries learned from live, up to that moment.
- "Does thinking help" compares the chain with the same live learner asked once per option, without putting earlier steps back in. Both see the same deliveries.

**Enough moments.** A moment counts as separable when the best option beats the second by more than two standard errors over the replays. The tests that need a right answer use at least 300 separable moments from at least 40 episodes. If an interval is still wider than five points to either side, the result is "undecided" and not "passed".

**Reading the text.** The text never controls anything. For scoring only, each kind of fact has a closed set of phrasings and is checked by program. A fact said in any other way counts as wrong and is not skipped. No language model judges.

If "does thinking help" fails while the others pass, the thought is an honest explanation but not a better decision, and the owner is told exactly that. In today's simulator this is the likely result, because the search already knows nearly everything that matters.

**The world comes first.** Measured on 2026-12-16: of 160 replayed decisions (which rover, which street), 70 have a clearly best option, and in 59 of these the planner already takes it. Real surprises, from records of real places and dates and never from numbers we make up, give the model something to be right about.

Nothing called thinking appears on a card before "does the thought decide" and "does only what matters turn it" have passed. Until then the card shows the expectations as expectations. The planner's reason is labelled as the planner's.

## Steps

1. **Expectations live.** The live learner on the page: what MiniMac expected, what the planner quoted, what happened. This is already being built and does not wait for anything here.
2. **The switch.** MiniMac's expectations rank the machines for an order once they are better than the planner's quote on the last 40 scored deliveries, and give the choice back when they are not.
3. **The chain.** Steps put back into the text, one option after another, with the limit on time. Compared with the live learner asked once per option.
4. **The tests** above, all of them, reported whichever way they fall.
5. **On the page:** each decision with its reasons and its result, as described above. The first version comes with the store and shows the planner's choices too; the steps of the chain are added to the same view.
6. **Imagined outcomes** in place of single numbers, if the latent tests carry it.
7. **Its own words,** learned live from true sentences about finished deliveries. First a measurement of how far that gets.

## A possible head start, not a condition

The better language run, `general-next-token-08` (40.4% where its parent had 35.5%), is not in the 1B model. Growing the mixture again from it takes no training step and would give every live learner a better latent to start from. Two rules if it is done: loss within 0.001 and accuracy within 0.1 points on 08's own validation rows, and lessons stored with the old model are not carried over, because the hidden states of two models do not mean the same.

A longer training run stays the owner's decision. Objective, data and hours are told before it starts, and the screen is recorded.
