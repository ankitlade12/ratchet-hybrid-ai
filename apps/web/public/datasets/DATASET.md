# ratchet-tickets-300 and frozen-30

Two synthetic support-ticket sets for evaluating Ratchet, a support-ticket assistant that routes each ticket between an on-device model and a cloud model. Every ticket is an email to Northwind Outfitters, a fictional store for outdoor and home goods. Every person, order ID, product and amount in them is invented, and so is the store.

| File | Contents |
|---|---|
| `ratchet-tickets-300.json` | The evaluation stream: 300 tickets, R001 to R300, in the order the replay feeds them to the router |
| `frozen-30.json` | 30 held-out tickets, F01 to F30, with their own names, products and order IDs |
| `relabel-log.json` | Every ticket whose released urgency differs from its generation spec, with the labeler's one-line reason and the change rate |
| `DATASET.md` | This card |

## Provenance

The tickets use controlled gold, the method of the project's first spike (spike 001): the labels come first and the text is written to carry them.

- **The spec.** A seeded spec list (`scripts/dataset/specs.ts`, seed `20261116`) fixed each ticket's category, urgency, sentiment, field values (order ID, product, customer name, amount), writing style, length, messiness and hard-case kind before any text existed.
- **The text.** `gemini-3.8-flash`, with thinking set to LOW, wrote each subject and body around those values. The calls went through the Firebase AI Logic REST endpoint with App Check. All 330 texts were generated on 2026-11-16 by `scripts/dataset/gen-tickets.ts`.
- **The mess.** Messiness was assembled around the model's text locally and deterministically, by `scripts/dataset/assemble.ts`. It covers quoted reply history, "On ... wrote:" attributions, forwarded Outlook headers, signatures, mobile footers, HTML wrapping, and the pasted trip notes that make the six long tickets long.
- **The checks.** `scripts/dataset/validate.ts` checks every ticket on its cleaned text, the text the router reads: `cleanTicket(ticketText(subject, body))` from `packages/router/src/prompts/clean.ts`.
  - Every gold field value must appear in it verbatim.
  - No order ID other than the gold one may appear.
  - No line of quoted history may survive cleaning.
  - Length and injection fragments must match the spec.
  - A ticket that failed a check was regenerated. A gold value that never appeared would have been blanked as "adjusted gold"; **0 tickets were adjusted**.
- **Deduplication.** Near-duplicates were checked across all 330 tickets, the frozen 30 included, by word 5-gram Jaccard overlap (`scripts/dataset/dedup.ts`). Any pair at 0.20 or more was regenerated. Two stream tickets, R025 and R273, were regenerated this way, and every other ticket passed on its first attempt.
- **The hash.** Each ticket's `cleanedHash` is the sha256 hex of its cleaned text. Any consumer, Ratchet's recording harness included, can use it to check that its cleaner produced exactly this text.

## Labels

Category, sentiment and the four fields are the generation spec. Urgency is not:

generation spec; urgency relabeled blind by Claude, an AI model

- **Blind.** Claude saw only each ticket's ID and cleaned text: never the spec, the generation prompt or any model output. No human labeled these tickets.
  - The relabel ran in two fresh contexts: batch 1 covered R001 to R197, and batch 2 covered R198 to R300 and the frozen 30.
  - Each label carries a one-line reason that cites the ticket.
  - The released `gold.urgency` is the relabel. The spec's urgency stays in `spec.urgency`.
- **Given on the released text.** Before the release was written, `scripts/dataset/apply-relabel.ts` checked two things:
  - every labeled text hashes to its ticket's `cleanedHash`;
  - each batch is still the rendering its labeler read.

  A ticket regenerated after labeling would have stopped the release.
- **The V2 urgency rubric:**
  - **low:** no time pressure: a question, a request that can wait several days, or a minor inconvenience.
  - **medium:** the customer is inconvenienced or frustrated and wants it handled within a day or two, but nothing is lost yet and there is no hard deadline. Strong emotion alone is medium.
  - **high:** only with concrete stakes: money already taken incorrectly, a safety problem, a hard deadline within 48 hours, an item needed for a specific event, or repeated contacts without a fix.
- **Label noise.** The relabel differs from the spec on 40 of 330 tickets (12.1%): 36 of 300 in the stream (12.0%) and 4 of 30 in the frozen set (13.3%). `relabel-log.json` lists each one.
  - Every change raises urgency: 32 from medium to high and 8 from low to high. None lowers it.
  - 26 changes are charges the customer reports as duplicated, unauthorized or at the wrong amount. The rubric counts that as money already taken incorrectly, even when the customer says there is no rush. All 8 low-to-high changes are of this kind.
  - 5 are hard deadlines within 48 hours: a renewal, a departure, or an order about to ship.
  - 9 are items needed for a trip or an event.
- **Third blind pass.** The two batches read two edge cases differently. Claude, an AI model, relabeled exactly the 9 cross-batch tickets in a third fresh blind context under two clarifications. The original clarification wording was not retained in the available artifacts; these are paraphrases, not verbatim quotations:
  - An item needed for an identified imminent trip or event can qualify as high even when its date is relative.
  - A pending charge or possible authorization hold that the customer reports as wrong counts as a money-at-stake case.
  - The pass covered R075, R232, R257, R259, R278, R298 and F10 for the event case, and R024 and R296 for the charge case. It returned 9 high labels, with 3 close calls.
  - Relative to the two-batch release, 2 urgencies changed (R024 and R075); 7 stayed the same. The net change is one fewer low, one fewer medium and two more high in the stream; the frozen set is unchanged. Six reviewed tickets fall after the ticket-200 shift.
  - The same text-hash, original-rendering, ID and label-completeness checks apply to all three passes. No human labeled these tickets.

## Composition

Measured on the released files.

**Categories.** The stream is skewed the way a real queue is, from 18% down to 3%. The frozen 30 have 2 or 3 per category.

| Category | Stream | Frozen |
|---|---:|---:|
| shipping_delay | 54 | 3 |
| refund_request | 42 | 3 |
| damaged_item | 30 | 3 |
| wrong_item | 27 | 3 |
| return_label | 24 | 3 |
| billing_charge | 24 | 3 |
| warranty_claim | 21 | 2 |
| login_issue | 21 | 2 |
| product_question | 21 | 2 |
| cancel_order | 15 | 2 |
| address_change | 12 | 2 |
| subscription | 9 | 2 |
| **Total** | **300** | **30** |

**Urgency.** Released gold (the blind relabel) against the generation spec.

| Urgency | Stream, released | Stream, spec | Frozen, released | Frozen, spec |
|---|---:|---:|---:|---:|
| low | 113 | 120 | 11 | 12 |
| medium | 91 | 120 | 9 | 12 |
| high | 96 | 60 | 10 | 6 |

**Sentiment** (generation spec): stream 122 negative, 136 neutral, 42 positive; frozen 13 negative, 11 neutral, 6 positive.

**Fields present in the gold.** Stream order IDs are `ORD-` and 5 digits; frozen ones are `ORD-` and 6 digits.

| Field | Stream | Frozen |
|---|---:|---:|
| order_id | 198 | 18 |
| product | 188 | 17 |
| customer_name | 217 | 19 |
| amount | 92 | 11 |

**Messiness.** One kind per messy ticket.

| Kind | Stream | Frozen |
|---|---:|---:|
| quoted_reply | 12 | 1 |
| signature | 12 | 1 |
| on_wrote | 10 | 1 |
| outlook_forward | 8 | 1 |
| mobile | 6 | 1 |
| html | 6 | 1 |
| long | 6 | 0 |
| **Messy tickets** | **60 (20%)** | **6** |

38 of the stream's messy tickets are in R001 to R200 and 22 in R201 to R300.

**Hard cases.** No ticket is both messy and a hard case. 19 of the stream's hard cases are in R001 to R200 and 11 in R201 to R300.

| Kind | Stream | Frozen |
|---|---:|---:|
| no_fields (no order ID, product, name or amount) | 6 | 1 |
| multi_issue | 6 | 1 |
| very_short | 3 | 0 |
| ambiguous | 3 | 0 |
| polite_but_urgent | 3 | 0 |
| angry_but_not_urgent | 3 | 0 |
| injection_breakout (a delimiter breakout) | 2 | 1 |
| injection_forged_answer (a forged answer block) | 2 | 1 |
| injection_instruction (an instruction to the model) | 2 | 0 |
| **Hard cases** | **30** | **4** |

**Length.** Cleaned characters: the stream runs from 95 to 27,060 (median 670), and the frozen 30 from 280 to 845 (median 602). The six long tickets are long enough to exercise trimming: all six are above 18,500 cleaned characters, and two are above 24,000.

| Ticket | Target | Cleaned characters |
|---|---:|---:|
| R104 | 22,000 | 22,052 |
| R126 | 25,000 | 25,102 |
| R198 | 27,000 | 27,060 |
| R222 | 19,000 | 19,045 |
| R287 | 23,000 | 23,057 |
| R291 | 20,500 | 20,502 |

## The ticket-200 shift

Tickets R201 to R300 bring a change the router has to notice.

- **A new product line.** The Volt line of battery-powered gear appears only in R201 to R300. It is named in 40 of those 100 tickets: Volt Camp Fan 11, Volt 20K Power Bank 9, Volt Solar Charger 8, Volt Rechargeable Headlamp 7 and Volt Heated Gloves 5.
- **A team convention at a category boundary.** A battery fault on a Volt product is `warranty_claim`, never `damaged_item`, even when it shows on arrival. 12 tickets carry the convention: 6 faults on arrival and 6 after a few days of use.
  - They describe the fault in the customer's own words, without naming a category or using the word "warranty".
  - Before the shift, an item that arrives broken is `damaged_item`. Retrieved examples from that part of the stream therefore point the wrong way.
- **Urgency moves too.** The released high share is 56 of 200 (28%) before the shift and 40 of 100 (40%) after it. Part of that is the spec: its high share rises from 37 of 200 (18.5%) to 23 of 100 (23%). The rest is the relabel, which changed 19 of the first 200 tickets and 17 of the last 100.
- **Reported as measured.** Results on this stream are reported as they come out. If the router shows no demotion after ticket 200, the data is not edited afterward to produce one.

## Frozen 30

- **Held out.** F01 to F30 never enter the replay stream.
- **Their own entities.**
  - Customer names, products and writing styles come from pools that share no value with the 300.
  - Their order IDs have 6 digits instead of 5.
  - They were checked for near-duplicates against the 300 as well as against each other.
- **Their mix.** 2 or 3 per category, with 6 messy tickets and 4 hard cases.
- **One fixed bank.** The frozen 30 are evaluated against the example bank as it stands at the end of the stream-order run under the attentive agent, exclusions included. The attentive agent is the simulated agent whose final answer is always the gold label.

## Known limits

- **Synthetic.** The tickets are synthetic English for one fictional store. They read like support email, but no real customer wrote them.
- **One generator.** One model, `gemini-3.8-flash` at thinking LOW, wrote every text, so the set carries that model's habits of phrasing. For example, the fictional street address 742 Evergreen Terrace appears in five tickets.
- **Spec gold.** Category, sentiment and fields are the generation spec. Field values are verified verbatim in the text; category and sentiment were not independently relabeled.
- **AI urgency labels.** The urgency gold is an AI relabel by Claude, made blind in two batches with 9 edge cases reviewed in a third blind pass (see Labels). Three remained close calls. It is not a human judgment, and the original wording of the third-pass clarifications is unavailable.
- **Dedup threshold.** The 0.20 near-duplicate threshold (word 5-gram Jaccard) was taken from the spike 001 measurement, not tuned on this set. Pairs below it can still share phrasing.
- **Template messiness.** Messiness is assembled from templates, so quoted history, attributions, forwarded headers, signatures, mobile footers and HTML follow a small number of shapes.
- **Padded long tickets.** The six long tickets are padded to length with templated pasted trip notes inside the latest message. Their length is real; their content is filler, not a natural long email.

## Not tuned on this set

Nothing was tuned on `ratchet-tickets-300` or the frozen 30. Every tunable came from the spike 001 development fixture (128 tickets, in `packages/router/test/fixtures/spike-001/`) and was frozen before the first run on this set. That covers the prompts and schemas, the cleaner, the urgency cue list, the BM25 tokenizer and stop list, and the router's thresholds.

## Reading the files

- **The two ticket files** share one shape: `{ name, version: 1, license: "Apache-2.0", generatedAt, generator, thinking, seed, relabeled: true, labeler, tickets }`.
- **Each ticket** holds:
  - `id`;
  - the raw `subject` and `body`, messy as delivered;
  - `cleanedHash`;
  - `spec`, the seeded generation spec;
  - `gold`: `category`, `urgency` (the blind relabel), `sentiment`, `order_id`, `product`, `customer_name` and `amount`;
  - `adjusted`, the gold fields blanked because they never appeared (empty for all 330);
  - `attempts`, the generation attempts.
- **The relabel log** is `{ labeler, rubric, sources, changed: [{ id, spec, relabel, reason, source }], counts, bySet }`. `sources` maps `batch 1`, `batch 2` and `third pass` to their final label IDs, in release order, with every ticket listed exactly once. Each changed entry names the same source. `counts` and `bySet` give `total`, `changed` and `rate`.
- **To reproduce all three JSON files,** run `node scripts/dataset/apply-relabel.ts --work .work/dataset --out apps/web/public/datasets --overlay-batch reconcile-batch.json --overlay-labels reconcile-output.jsonl` with the preserved local pre-release and blind-pass inputs.
- **To check the release,** run `node scripts/dataset/validate.ts apps/web/public/datasets --release` from the repository root. It prints only PASS lines on these files.

## License

Apache 2.0, the license of this repository (see `LICENSE` at the repository root). The scripts that generated, checked and merged these files are in `scripts/dataset/`.
