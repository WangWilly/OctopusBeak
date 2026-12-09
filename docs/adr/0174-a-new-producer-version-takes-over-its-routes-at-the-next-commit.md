# A new producer version takes over its routes at the next commit

Status: accepted

Amends [ADR 0011](./0011-orthogonal-transaction-taxonomy-and-enrichment.md). Declares the evidence [ADR 0171](./0171-matched-evidence-proves-a-card-bill-payment-or-an-own-account-transfer.md) introduced.

ADR 0171 gave deposit Kinds new evidence kinds: the own-account number match, its counterpart, and the Preview statement match. The Cathay producer also began writing `credit-card-statement-relation`. The package added these to the existing rows of `bank/deposit-kind-enrichment` v4 and `cathay/domestic-deposit/automatic-enrichment` v1. A store installed earlier holds those rows as first published. `taxonomy_producer_compatibility` takes only inserts and is unique on the output code, so those rows cannot grow. Such a store records Kinds whose evidence its producer version does not declare (issue #601).

**A producer version whose published rows cannot declare what it writes is replaced by a new version.** Bank v5 and Cathay v2 declare every evidence kind they write. The bank producer moves all its Kind routes to v5. Cathay moves only its Kind route to v2. Its category, counterparty role and counterparty display routes stay on v1, because no Cathay row writes those fields. The v2 Kind route is `derived`, because no source Kind reaches it. The v4 and v1 rows stay in the package as they were published, so every store and the package agree on them.

**The new route starts at the commit after the store opens, and the old route ends there.** The taxonomy seed sets the old route's `valid_to_commit_sequence` and inserts the new route with that sequence as its start. The route trigger refuses a change to a route's subject, field, scope, producer, producer version, origin policy or taxonomy. It does not guard `route_id`, `valid_from_commit_sequence` or `valid_to_commit_sequence`, so a later update could also move or reopen a closed route. Only this seed step writes them, once per store. So exactly one Kind route per scope is active at every Canonical Knowledge Point, as ADR 0011's specification requires. A store with no commits hands over at commit 2, and the baseline does the same. The first commit is a capture, and a derived Kind is only ever written in a later projection commit.

**Every derived deposit Kind is written once more under its new route.** A `kind-rederivation` entry re-derives every Kind on the next open. A Kind's route is part of what the projection compares, so each bank and Cathay Kind gets a new assertion with the same value and evidence, and the v4 or v1 assertion is superseded. Kinds, Cash flow and Spending do not change. The rewrite costs about 2.2 KB per derived Kind, once.

**A historical read selects each enrichment as it stood at its knowledge point.** The rewrite restamps every stored current Kind row at the handover commit. Historical Spending and the historical Purchase report therefore run the projection's own selection rule at their knowledge point: assertions created by then, on a route active then, and not yet withdrawn or superseded. They no longer filter today's rows by their stamp. Before this change a re-derivation that changed a Kind hid that row from every earlier historical read, and the handover would have hidden every deposit row.

**A check proves that every pair a derived producer writes is declared by the version it writes under.** `derived-enrichment-declarations.check.ts` runs the Kind and Kind-category producers over every Kind route scope, recorded event, direction, rule-reaching description and relation the projection can supply. A relation field or match variant added to the types fails to compile until the check lists it. An undeclared pair fails the check before it ships, and the fix is then a new version, not an edit to a published row.

**Each published producer version has a frozen manifest.** `scripts/taxonomy-producer-manifests/` holds one file per producer version, with its confidence threshold and every compatibility row. `taxonomy-producer-manifests.check.mjs` fails when a published row is edited or removed, and its message says to add a new version instead. A new version, or a row for a new output, fails until `scripts/write-taxonomy-producer-manifest.mjs` records it. The writer refuses to change a published row. A new output on a published version still needs a taxonomy seed step, because a store gets it only by insert.

**An older App must not open a store after the handover.** [ADR 0083](./0083-automatic-updates-from-github-releases.md) and the versioning policy in `CONTEXT.md` never let an older application write a newer database. If an older App does open one, its projection writes v4 or v1 Kinds for the rows it refreshes, and those supersede the v5 and v2 assertions. The closed routes then hide the v4 and v1 assertions from every read after the handover, so those rows show no Kind. They get one again only when a newer App refreshes them. No guard refuses such an open today. The baseline check refuses only another baseline version, and an App ignores operational migration keys it does not know. A guard added now would protect only against Apps released after it, so this ADR adds none.

## Considered options

- **Extend the existing rows in place.** Rejected. It needs an `UPDATE` the table forbids, and it changes what a published version means.
- **Route Cathay's relation Kinds through the bank producer.** Rejected. One scope has one Kind route, so Cathay's Kind route would still have to change producer, and the same handover would be needed.
- **Keep the old routes open beside the new ones.** Rejected. Two routes would be active for one scope, which ADR 0011's specification forbids.

## Consequences

- A store keeps the v4 and v1 rows and their closed routes. Historical reads before the handover read the v4 and v1 assertions.
- A historical Spending read now computes the enrichment selection from assertion history instead of reading stored rows, so it reads more rows than before. No App screen calls a historical read today.
- User categorizations and tags still filter their stored projection rows by stamp in historical reads. A re-derivation does not restamp them, because their values do not change.
- The first open after this change rewrites every bank and Cathay derived Kind once. On 2,000 deposit rows that open took about 6 seconds instead of 0.4, and added about 4.4 MB.
- Later evidence kinds follow the same path: a new producer version, a seed step that hands over its routes, and a `kind-rederivation` entry.
