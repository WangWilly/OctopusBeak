# A new producer version takes over its routes at the next commit

Status: accepted

Amends [ADR 0011](./0011-orthogonal-transaction-taxonomy-and-enrichment.md). Declares the evidence [ADR 0171](./0171-matched-evidence-proves-a-card-bill-payment-or-an-own-account-transfer.md) introduced.

ADR 0171 gave deposit Kinds new evidence kinds: the own-account number match, its counterpart, and the Preview statement match. The Cathay producer also began writing `credit-card-statement-relation`. The package added these to the existing rows of `bank/deposit-kind-enrichment` v4 and `cathay/domestic-deposit/automatic-enrichment` v1. A store installed earlier holds those rows as first published. `taxonomy_producer_compatibility` takes only inserts and is unique on the output code, so those rows cannot grow. Such a store records Kinds whose evidence its producer version does not declare (issue #601).

**A producer version whose published rows cannot declare what it writes is replaced by a new version.** Bank v5 and Cathay v2 declare every evidence kind they write. The bank producer moves all its Kind routes to v5. Cathay moves only its Kind route to v2. Its category, counterparty role and counterparty display routes stay on v1, because no Cathay row writes those fields. The v2 Kind route is `derived`, because no source Kind reaches it. The v4 and v1 rows stay in the package as they were published, so every store and the package agree on them.

**The new route starts at the commit after the store opens, and the old route ends there.** The taxonomy seed sets the old route's `valid_to_commit_sequence` and inserts the new route with that sequence as its start. The route trigger already allows a change to `valid_to_commit_sequence` and refuses any other change. So exactly one Kind route per scope is active at every Canonical Knowledge Point, as ADR 0011's specification requires. A store with no commits hands over at commit 2, and the baseline does the same. The first commit is a capture, and a derived Kind is only ever written in a later projection commit.

**Every derived deposit Kind is written once more under its new route.** A `kind-rederivation` entry re-derives every Kind on the next open. A Kind's route is part of what the projection compares, so each bank and Cathay Kind gets a new assertion with the same value and evidence, and the v4 or v1 assertion is superseded. Kinds, Cash flow and Spending do not change. The rewrite costs about 2.2 KB per derived Kind, once.

**A check proves that every pair a derived producer writes is declared by the version it writes under.** `derived-enrichment-declarations.check.ts` runs the Kind and Kind-category producers over every Kind route scope, recorded event, direction, rule-reaching description and relation the projection can supply. A relation field or match variant added to the types fails to compile until the check lists it. An undeclared pair fails the check before it ships, and the fix is then a new version, not an edit to a published row.

## Considered options

- **Extend the existing rows in place.** Rejected. It needs an `UPDATE` the table forbids, and it changes what a published version means.
- **Route Cathay's relation Kinds through the bank producer.** Rejected. One scope has one Kind route, so Cathay's Kind route would still have to change producer, and the same handover would be needed.
- **Keep the old routes open beside the new ones.** Rejected. Two routes would be active for one scope, which ADR 0011's specification forbids.

## Consequences

- A store keeps the v4 and v1 rows and their closed routes. Historical queries before the handover read the v4 and v1 assertions.
- The first open after this change rewrites every bank and Cathay derived Kind once. On 2,000 deposit rows that open took about 6 seconds instead of 0.4, and added about 4.4 MB.
- Later evidence kinds follow the same path: a new producer version, a seed step that hands over its routes, and a `kind-rederivation` entry.
