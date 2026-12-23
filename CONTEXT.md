# Octopus Beak

This context covers guided first-run setup and the financial automation needed to collect, import, and review a user's data.

## Language

### Desktop Release

**Desktop application release**:
A versioned, installable OctopusBeak desktop application distributed with the platform-specific installers needed by its supported operating systems. It is distinct from publishing a reusable project package.
_Avoid_: package release, source release

**Package publication**:
Publishing a reusable project package for installation as a dependency. It is outside the desktop application release flow.
_Avoid_: desktop release, installer release

**Release source**:
The protected source line whose selected version becomes the next desktop application release. Release version changes are written back to this source before packaging.
_Avoid_: feature branch, build branch

**Release target**:
A supported operating-system and CPU-architecture combination for which the desktop application produces a distributable artifact.
_Avoid_: package target, runtime platform

**Installable artifact**:
A distributable file produced for a release target and attached to the application release.
_Avoid_: package, source archive

**Immutable release version**:
A version that, once created for release, is never rewritten or replaced as part of normal recovery. Failed packaging or publication is repaired by retrying that same version.
_Avoid_: retry version, replacement version

**Release recovery**:
The operation that resumes packaging and GitHub Release publication for an existing immutable release version after a prior release run failed. It does not change the version or create another tag.
_Avoid_: rerun bump, rollback release

**Release preflight**:
The required verification of source integrity, dependencies, code, and runtime behavior before a new release version may be created. A failed preflight produces no release version.
_Avoid_: post-release check, installer smoke test

**Staged release**:
A release that temporarily holds generated notes and installable artifacts until the complete release target build succeeds. It is not formally published until the release gate passes.
_Avoid_: unpublished version, source draft

**Artifact integrity record**:
A digest record published with installable artifacts so a recipient can verify that each downloaded file is complete and unchanged.
_Avoid_: package integrity, source checksum

### Product

**Onboarding progression**:
The guided sequence that helps a person configure a credential source, collect statements, import them, and confirm the resulting overview. It begins after the person opts in from First-run Welcome or restarts it from Settings, controls application navigation while active, and permits an explicit Onboarding Exit rather than free navigation between pages.
_Avoid_: First-run Welcome, welcome screens

**Onboarding exit**:
The person's explicit departure from Onboarding Progression that restores normal application navigation while any already-started Automation Task Run continues. It is distinct from cancelling that run; returning to onboarding requires starting the progression again rather than resuming the exited progression.
_Avoid_: Workflow cancellation, run cancellation, onboarding completion

**Onboarding restart**:
A fresh Onboarding Progression that resets guidance progress while retaining entered Sign-in Details, source selections, and imported data, without requiring the person to enter existing settings again. Restart cancels any still-running workflow from the exited progression before a new run may start; the old run's result does not complete the new progression.
_Avoid_: Resume exited onboarding, clear credentials, financial data reset

**First-run Welcome**:
A one-time, resumable, swipe-through introduction shown before Onboarding progression for a genuinely empty new user. Existing product data or any existing Onboarding progression state identifies an existing user and bypasses it. First-run Welcome preserves the selected language and current slide across restarts, and completes only after the person explicitly chooses whether to begin bank automation; restarting onboarding from Settings never includes it.
_Avoid_: Welcome screens, onboarding intro

**Credential setup**:
The act of enabling a credential source, entering its credentials, and choosing the statement types required before collection.

**Sign-in details**:
The user-facing name for the identifiers, passwords, and related values a person supplies so a supported source can authenticate. They remain on the person's device; the Traditional Chinese UI calls them 「登入資料」, while certificate files remain certificates rather than sign-in details.
_Avoid_: Credentials, 憑證

**Sign-in erasure**:
A person's deliberate removal of every source's Sign-in Details together with the source-side session state derived from them, such as signed-in browser sessions, email authorization, and trusted-device registrations. It leaves financial data, enabled sources, and schedules untouched, so every enabled source needs setup again before it can collect.
_Avoid_: Sign out, credential reset, partial sign-in clearing

**Sign-in identifier**:
A provider-specific, non-password value used to identify a person during authentication. Its user-facing name is defined by the supported source; current Taiwan bank and securities sources may identify it as a Taiwan ID number or online banking code, while future sources must not inherit that meaning automatically.
_Avoid_: Generic user ID, credential, authentication secret

**Statement selection**:
The set of statement types explicitly chosen by a person for an enabled credential source to collect, expressing collection intent rather than evidence of product ownership. A multi-product source starts without an automatic all-products selection, and newly supported products remain outside the selection until chosen.
_Avoid_: Institution source coverage, inferred product ownership, automatic all-products collection

**Collection scope version**:
A sanitized version of the enabled product streams, Statement Selections, identity scope, query coverage, completeness semantics, and other non-secret Integration configuration that determines what one Source Capture means. A collection attempt records and revalidates this version before admission; authentication-secret rotation and purely presentational or scheduling changes do not create financial knowledge or change it.
_Avoid_: Credential version, UI settings version, Capture contract version, secret fingerprint

**Human-attestation contract**:
A versioned Integration contract established through deliberate human review of live provider behavior and sanitized fixtures when the provider does not expose an explicit identifier or guarantee. It governs deterministic Workflow admission, omission, grouping, and candidate handling with declared non-provider provenance; it is not an end-user confirmation flow, a User Assertion, or a provider guarantee.
_Avoid_: Human assistance, runtime approval prompt, user relation correction, provider-attested contract

**Trusted financial overview**:
A reviewable, traceable view that unifies a person's imported cash, deposits, liabilities, investments, foreign currency, crypto assets, income, spending, and statement activity across supported sources. Analysis must preserve the distinction between verified data, known gaps, and user-supplied assumptions.
_Avoid_: Dashboard, portfolio view, financial summary

**Net position**:
A person's assets minus liabilities in the Trusted Financial Overview. It is one TWD total when every account converts at the valuation date, otherwise each currency's own amount. It states whether the figure shown includes preview financial data; the history's preview markers are separate.
_Avoid_: Net worth (in code and DTOs), asset value, balance total

**Financial page**:
One of the Overview, Assets, Liabilities, Spending and Cash flow pages of the Trusted financial overview. Each shows one complete page that a PGlite live view delivers and updates when committed data changes; Automation and Settings are not Financial pages.
_Avoid_: Dashboard route, live page

**Financial account**:
A persistent account identity established by one integration namespace, source connection, contract-defined stable account key, and identity epoch, used to organize that source scope's transactions, balances, liabilities, holdings, statements, and product terms. It persists across Captures and Import Runs within that scope but is never merged with an account from another integration or connection, even when both may represent the same real-world account.
_Avoid_: Cross-source account, display group, individual card

**Canonical local identifier**:
An opaque durable reference assigned independently of account numbers, card keys, provider identifiers, content hashes, display values, and other business fields. It names an already admitted canonical object but does not prove uniqueness or identity continuity, which remain enforced by the object's contract-defined source scope and stable-key constraints.
_Avoid_: Business-key identifier, deterministic content hash, identity evidence, display ID

**Canonical identity invariant**:
A contract-established source scope, stable key meaning, and identified subject property whose change means the prior identity contract was wrong or a new Identity Epoch has begun, rather than an ordinary field revision. Optional subtype, display metadata, lifecycle state, and financial measurements are not identity invariants merely because they appeared when the entity was first admitted.
_Avoid_: Mutable entity field, optional classification, display label, current financial state

**Institution**:
The contract-established provider reference that maintains a Financial Account, such as a bank, broker, card issuer, fund platform, or crypto service. Its provider type is a technical taxonomy rather than a regulatory determination; an integration must map external provider identifiers uniquely before admission rather than creating provisional or conflicted Institution identity.
_Avoid_: Supported source, corporate-group brand, workflow provider code

**Intermediary source**:
A supported source that reports Financial Accounts maintained by other Institutions rather than by itself, such as TDCC e-Passbook reporting broker securities accounts and bank settlement accounts. Each reported account's Institution is the maintaining broker or bank, while the Source connection belongs to the intermediary. The TDCC e-Passbook App's official Traditional Chinese name is 集保e手掌握 (formerly 集保 e 存摺).
_Avoid_: TDCC as Institution, aggregator account, depository-owned account

**Direct source precedence**:
The rule that, for one Institution, product, and currency, a Financial Account collected from a source operated by that Institution counts toward totals ahead of any account an Intermediary source reports there. An intermediary account is covered while, for every currency it holds, the direct source holds at least one current account for that Institution and product in that currency; a currency the direct source does not collect, such as USD at a bank whose direct source collects only TWD, leaves the intermediary account counting. A covered intermediary account stays visible in its own account view but is excluded from totals, net worth, activity, and spending; nothing compares account numbers, and no identities merge.
_Avoid_: Account matching, cross-source deduplication, identity merge, user-selected authority

**Institution source coverage**:
The many-to-many mapping that records which Institutions and products a supported source can collect or import. Coverage does not make a supported-source identifier the canonical identity of an Institution.
_Avoid_: Source connection, Institution identity, account ownership

**Preview features**:
The person's opt-in setting, labelled 「預覽測試功能」 in the Traditional Chinese UI, that makes Preview Sources available. Turning it off hides every Preview Source, stops its collection, and removes Preview Financial Data from every view and total while retaining that data until the person explicitly deletes it.
_Avoid_: Beta mode, experimental flag, unverified mode

**Preview source**:
A supported source, shown as 「預覽來源」, whose collection has no live-verified source contract and is offered only while Preview Features are on, with its own Sign-in Details. It writes only Preview Financial Data, never a Source Capture or any canonical fact, and is hidden and not collected while a verified source covers the same Institution and product.
_Avoid_: Unverified source, beta connector, provisional canonical source

**Preview financial data**:
Account balances, transactions, and card statements collected by a Preview Source or an Attached Preview Product and kept apart from canonical financial data. Its balances count toward assets, liabilities, and net worth with a visible preview marker, a credit balance being the used credit that is negative when overpaid; its transactions appear only in their own account view, outside spending, classification, transfer pairing, and cross-source deduplication. Its card statements are the one exception: a statement that reports its closing date or cycle end may serve as preview-derived evidence that a canonical deposit outflow is a card bill payment, by the same total or minimum-payment match as a canonical Statement, and the transaction says so; its paid amount never does, and a statement without a closing date or cycle end is never evidence. It still refuses missing currencies and keeps source amounts exactly rather than filling defaults.
_Avoid_: Canonical assertion, verified data, low-confidence canonical record

**Preview authorization pairing**:
The lasting link, inside one preview credit account, between a pending card authorization and the posted purchase it became. A paired authorization is shown only through its posted purchase; an unpaired one stays visible as pending, and a pending authorization that vanishes from the source is not treated as cancelled. It never links two posted purchases, crosses accounts or sources, or reassigns an established link.
_Avoid_: Preview deduplication, transaction merge, cross-source match

**Preview billing supersession**:
The lasting link, inside one preview credit account, from an unbilled posted purchase to the billed purchase that replaced it when the source changed the purchase's identity at billing. The unbilled purchase is then shown only through its billed replacement. Like Preview Authorization Pairing, it never links two billed purchases, crosses accounts or sources, or reassigns an established link.
_Avoid_: Unbilled duplicate merge, statement deduplication, pending-to-posted pairing

**Preview time deposit closure**:
The judgment that a preview time deposit has matured or been terminated because a complete time-deposit list from its source no longer contains it. A closed deposit stops counting toward assets; a list that cannot be shown complete fails the run rather than closing or keeping any deposit.
_Avoid_: Stale balance, inferred maturity date, missing-account carry-forward

**Preview loan**:
A loan collected as Preview Financial Data, counted on the liabilities side with a preview marker. Each collection records one snapshot of the source's current terms, such as the outstanding balance, rate, next payment, installments and maturity, leaving absent what the source does not report; it carries no repayment history. Like a time deposit, it is judged closed only when a complete loan list from its source no longer contains it, and a source whose list cannot be shown complete keeps its last snapshot.
_Avoid_: Canonical loan, loan transaction, repayment schedule

**Preview foreign currency**:
The preview product for non-TWD deposit accounts at an Institution whose verified source collects only TWD deposits, chosen separately from deposits in a Statement Selection. Its balances and transactions keep their source currency exactly.
_Avoid_: Foreign deposit as deposit, converted transaction

**Outside financial data**:
Financial data kept apart from canonical data, namely Preview Financial Data and Manual Assets. It counts toward totals and the Net position with its own marker, and the Financial pages read it together with canonical data in one snapshot.
_Avoid_: Non-canonical data, extra accounts

**Manual asset**:
An asset a person enters by hand in one of the categories cash (a Manual Account), house, insurance (its cash value), vehicle, Labor Pension individual account, or other, kept outside canonical financial data and never a Financial Account. Its value comes only from its Manual Valuations; it counts toward assets and net position with a visible manual marker, in any currency, converted at the valuation date, and a currency without a rate leaves it out of the TWD total with that currency listed rather than withholding the total. A protection-only insurance policy has no cash value and is not a Manual Asset. No category covers deposits, securities, funds, or crypto, which sources collect, and nothing matches a Manual Asset against a collected account. Selling or surrendering it records an end date, after which it no longer counts while its history stays; deleting it, meant for one created by mistake, removes its history too. A Manual Asset survives a Canonical Reset and is removed only by the person's own explicit action.
_Avoid_: Manual Financial Account, user-asserted balance, preview asset, net worth item

**Manual valuation**:
One dated value of a Manual Asset: amount, valuation date, valuation source, and an optional note. Every valuation is kept, the latest is the current value, and one asset has at most one valuation per date, a later entry for the same date replacing it. The valuation source is chosen from a list fitting the asset, such as own estimate, actual-price registration, appraisal report, insurer statement, used-vehicle quote, or purchase price. A value is never depreciated or adjusted automatically; a valuation older than its asset's freshness period is shown as stale.
_Avoid_: Balance observation, depreciation, auto-valuation, purchase price as current value

**Manual account**:
A Manual Asset for cash a person tracks by hand, such as a wallet, whose transactions the person enters: an expense (`purchase`), a receipt (`receipt`, never income), or a transfer between two Manual Accounts recorded on both sides and outside Spending. Its balance is the latest counted balance, itself a Manual Valuation with the opening balance as the first, plus the transactions after it; a difference between counted and recorded cash is never turned into a transaction. Expenses count in Spending and take a Personal Category, but never join cross-source deduplication or transfer pairing with collected accounts. Manual transactions belong only to a Manual Account and are never added to a collected Financial Account.
_Avoid_: Manual transaction on a bank account, cash Financial Account

**Attached preview product**:
A product without a live-verified source contract that a verified source collects during its own sign-in while Preview Features are on, writing only Preview Financial Data for that product. A product whose collection cannot share the verified source's sign-in is offered as its own Preview Source instead.
_Avoid_: Partially verified source, preview mode of a verified source

**Preview source promotion**:
The replacement of a Preview Source by a verified source contract for one Institution and product. Its Preview Financial Data is deleted and the data is recollected through canonical admission; preview records are never migrated into the canonical model.
_Avoid_: Record migration, trust upgrade in place, merge

**Preview structure report**:
A sanitized description of a Preview Source's responses, listing endpoints, statuses, field names, types, and bounded codes but never identifiers, names, amounts, dates, or free text. The person reviews it in full and sends it only by pasting it into a prefilled public issue; the App transmits nothing itself.
_Avoid_: Crash report, telemetry, raw response upload

**Usage statistics**:
The opt-in, off-by-default daily anonymous ping of ADR 0078: the app version, macOS major and minor version, macOS language (Chinese or English), first-launch week, whether it is the install's first ping of the week and month, and the past week's failure counts by task, Failure code and stage, sent at most once per Asia/Taipei day and kept by the receiver only as daily totals. It carries no identifier, nothing from the ledger or sign-in details, and no run detail beyond those counts. Besides an Error report the person sends by hand, it is the only data the App itself sends to OctopusBeak.
_Avoid_: Telemetry, analytics, tracking, crash report

**Error report**:
One failure the person chooses to send from a failed run's details (ADR 0081): the task, Failure code and stage, the app and macOS versions, the host's sanitized failure record when it matches, and an optional note with long digit runs masked and an optional email. Nothing is sent until the person selects Send; the receiver keeps it one year. It is distinct from a Preview structure report, which the person pastes into a public issue themselves.
_Avoid_: Crash report, automatic error upload, telemetry

**Financial account type**:
The required top-level classification `depository`, `credit`, `loan`, `investment`, or `other`; `depository`, `credit`, `loan`, and `investment` are all supported by current product paths. Every integration contract must resolve one value or cancel the attempted Source Capture, while an optional subtype is simply absent unless evidence supports it, such as `credit` with subtype `credit_card`.
_Avoid_: Product-specific table name, workflow label, unsupported inferred subtype

**Account identifier**:
A contract-defined stable source key used with integration namespace, source connection, and identity epoch to establish a Financial Account. It may be a provider account identifier or a contract constant only when the integration proves that the connection scope contains exactly one account of that kind; masks, labels, content hashes, card keys, and user input are not sufficient identity keys, and an integration without a stable account scope fails admission rather than creating a provisional account.
_Avoid_: Cross-source reconciliation key, display label, content hash

**Source account key**:
The durable, contract-defined key used to join one provider account scope across Captures. It is an identity key rather than a display value and may remain opaque when the provider does not expose a supported complete account number; preserving it never authorizes presenting it as a bank account number.
_Avoid_: Provider account number, display name, content hash presented as a number

**Provider account number**:
A nullable identifier explicitly reported by a source and admitted with a versioned evidence contract. It is shown only when the evidence supports a complete value of the relevant account kind; a credit-card mask belongs to a Card instrument, and an integration with no supported account-number field leaves the value absent.
_Avoid_: Source account key, masked card number, wallet label, login identifier

**Credit-card financial account**:
A `credit` Financial Account representing one issuer-managed primary-cardholder credit and billing portfolio within a source connection, under which multiple primary, supplementary, virtual, replacement, or renewed Card Instruments may generate transactions and statements. A card number, mask, product name, or billing cycle never establishes a separate account by itself; the integration must provide an account-level key or prove a single-primary-portfolio connection scope before it may use a fixed contract key.
_Avoid_: Individual card, masked PAN account, issuer-wide merge across connections

**Primary-cardholder portfolio scope**:
A source contract guarantee that one source connection and credit-card product stream exposes exactly one primary cardholder's issuer-managed credit and billing portfolio, allowing a fixed account key within that connection while retaining all cards as subordinate instruments. A login, a list of cards, shared dates, or the authenticated person's identity does not establish this guarantee unless the provider page semantics and integration fixtures verify the primary-account scope; supplementary-only or mixed-primary scopes fail admission.
_Avoid_: Logged-in-user assumption, all-cards-at-bank merge, card-list account inference

**Account lifecycle fact**:
A source-supported activation, suspension, closure, or comparable operational state of a Financial Account that requires a contract-established effective time because it changes synchronization and historical financial scope. Absence from a Capture or a state lacking its effective time cannot establish a lifecycle revision and instead fails admission when the contract requires that fact.
_Avoid_: Account identity status, missing-account inference, collection-time closure

**Time-deposit financial account**:
A `depository` Financial Account for one fixed-term deposit, collected only when the person's Statement Selection includes the source's time-deposit statement type rather than as part of demand deposits. Its maturity or early redemption is an Account Lifecycle Fact, established only from a complete time-deposit Capture, never from the deposit's absence alone.
_Avoid_: Demand-deposit balance line, product collection exclusion, closure by absence

**Crypto financial account**:
An `investment` financial account with evidence-supported subtype `crypto_exchange` or `non_custodial_wallet`. Provider wallet labels create separate financial accounts only when the source establishes independent ledger, balance, transaction-scope, or wallet identity.
_Avoid_: Crypto holding observation, token, UI wallet label

**Holding observation**:
A source-reported quantity, cost, or valuation of a Security held in an investment financial account, recorded as a distinct evidence checkpoint only when its integration contract can establish when the measurement was financially effective. The current holding is a projection from the latest valid observation, while transaction history remains a separate event record. A capture that declares a complete holding snapshot ends every earlier holding of its account that the snapshot omits, even when the snapshot is empty.
_Avoid_: Investment transaction, mutable current holding, liability balance

**Holding cost**:
The amount a source reports the person invested in a holding, read from the same Holding observation as its valuation and kept in that observation's currency. It is never reconstructed from trades or converted to TWD. The holding's unrealized return excluding distributions is (valuation − cost) / cost from that one observation; a holding whose source reports no cost has neither, and both show as 「—」 (ADR 0175).
_Avoid_: Cost basis reconstructed from trades, average cost, provider-reported return rate

**Passbook movement**:
An Intermediary source's record of a change in Security quantity that carries no settlement cash, such as a TDCC e-Passbook buy or sell row. It moves quantity only and never creates a cash fact; the matching cash comes from the settlement account. An unfamiliar movement code rejects the Capture.
_Avoid_: Investment transaction with estimated cash, quantity-times-price amount, raw movement text

**Investment transaction action**:
A source-reported investment event whose meaning is explicit in the provider record. `buy` and `sell` move both Security quantity and settlement cash; `corporate_action_in` and `corporate_action_out` move Security quantity with provider-reported zero cash; `dividend` records provider-reported cash with zero Security quantity. An unfamiliar provider label is not coerced from date, amount, or direction and instead rejects the Capture. Only buy and sell actions may participate in a bank-settlement Transaction Relation. The one exception is a MaiCoin TWD cash movement, which relates to the one bank row it uniquely matches by direction, amount and date (ADR 0145).
_Avoid_: Inferred trade, zero-price buy or sell, dividend as a Security purchase, corporate action as a funding relation outside ADR 0145

**Fund subscription source evidence**:
A provider-specific transaction description whose complete contract-defined structure identifies an outflow as payment for a fund subscription. A subscription phrase, destination reference, or private identifier alone is insufficient; the source namespace, direction, operation label, structured fund reference, event discriminator, and terminal system marker must agree before the transaction receives an investment-buy Kind.
_Avoid_: Keyword-only fund inference, hardcoded destination account, inferred investment from amount

**Crypto holding observation**:
A holding observation that references a Security classified as `cryptocurrency` within a crypto financial account. BTC, ETH, and similar assets are Securities held by the account rather than separate financial accounts; borrowing is not represented as a negative or liability holding.
_Avoid_: Crypto financial account, wallet, crypto loan

**Bounded trade history**:
The trade history of a source that reports trades only for a named trading pair, declared by its integration contract as covering exactly the pairs the source chose to request and never as complete. It does not bound the source's Holding observations, which stay complete snapshots, so a holding change the bounded trades cannot explain is expected rather than an admission failure.
_Avoid_: Complete trade history, inferred missing trade, pair-scan completeness

**Security**:
The Plaid-aligned canonical reference for an asset held in an investment financial account, classified by a security type such as equity, ETF, mutual fund, fixed income, derivative, cash, cryptocurrency, loan, or other. Classifying a cryptocurrency as a Security is a technical data-taxonomy choice and does not by itself assert that the asset is legally a security in Taiwan.
_Avoid_: Financial account, holding, legal securities determination

**Investment-account liability**:
An independently identifiable borrowing associated with investing is represented as a separate `credit` or `loan` financial account. Margin debt that the source reports only as part of an investment account, without independent account identity, remains a `margin_loan` balance observation on that investment account rather than becoming a liability holding or invented account.
_Avoid_: Liability holding, inferred loan account, negative Security

**Multi-currency financial account**:
A financial account whose transactions and balance observations may carry different currencies without being split into one canonical account per currency. An optional default currency never overrides the required currency of a transaction amount or balance observation; a currency subaccount is introduced only when the source explicitly establishes its identity.
_Avoid_: Account-per-currency, workflow currency folder, inferred currency subaccount

**Card instrument**:
A physical or virtual primary or supplementary card associated with a financial account. A different card number or mask does not by itself establish a separate financial account.
_Avoid_: Credit-card account, financial account

**Source connection**:
A persistent operational relationship through which a person authorizes or configures collection from one supported source, identified without authentication secrets and shared by every product stream collected under that same authorization. Its first-version identity is reproducible from the same provider login identity on a new device without migrated local state; password, OTP, solver, session, schedule, Statement Selection, and query-range changes preserve it, while a change to the provider login identity starts a new connection. It contains no task-run time, secret version, attestation version, or product type, and accounts from different connections never share canonical identity.
_Avoid_: Financial account, automation task run, query period, product stream, credential secret

**Source connection identity key**:
A versioned, deterministic, Institution-domain-separated, memory-hard reference derived from contract-normalized stable provider login identifiers without authentication secrets, reproducible on a new device without migrated local state. Only the derived value enters the canonical model; the lack of a portable secret leaves an accepted first-version residual risk of offline guessing or cross-store correlation.
_Avoid_: Random installation ID, password fingerprint, task-run ID, unversioned plain hash

**Source sync state**:
Opaque committed continuation and health state scoped to a source connection, product stream, and optional financial account when required by the provider. A cursor is operational state rather than financial evidence and advances in the same Canonical Financial Commit as the complete accepted Capture it covers; an integration whose source contract has no continuation state leaves it absent rather than inventing a collection-time watermark.
_Avoid_: Financial transaction ID, source capture, global connection cursor

**Sync attempt checkpoint**:
Disposable transport progress for resuming an incomplete collection attempt, such as a downloaded page or temporary continuation token. It never advances committed Source Sync State, establishes a Source Capture, enters historical queries, or authorizes partial financial facts, and may be discarded when the attempt succeeds, fails, or expires.
_Avoid_: Committed cursor, partial Capture, financial evidence, canonical checkpoint

**Source capture**:
An immutable metadata envelope produced only after one source-side collection event passes its integration contract and sync admission checks, recording observation time, contract version, one or more typed Capture Scopes, and zero or more compact Source Records. An unsupported or indeterminate required value cancels the entire attempted capture and emits an operational error; retries or reprocessing of an accepted capture are operational runs rather than new captures.
_Avoid_: Import run, canonical financial account

**Capture scope**:
A typed, queryable declaration of the source subject, product stream, optional financial-time range, and contract-proven completeness covered by one Source Capture. Only the integration contract may establish complete-snapshot, complete-range, or incremental semantics; an empty result or absent next page does not establish completeness by itself. Absence may withdraw prior source support only within comparable scopes whose completeness is proven, while integration-specific supplementary metadata may remain in the compact Source Record payload but cannot authorize withdrawal.
_Avoid_: Best-effort completeness, payload-only scope, empty-result withdrawal, transport page

**Source record**:
An immutable, compact evidence projection emitted by an integration within exactly one Source Capture, consisting of a common identity and provenance envelope plus a contract-versioned record-kind payload containing only the source identifiers and financial values required for canonical mapping. It is not a replayable file, response, or page; product calculations consume typed canonical facts rather than its integration-specific payload. Repeated collection of an identical source claim may add provenance without duplicating its Canonical Assertion, while a newly discovered backfilled claim remains new knowledge even when its effective time is in the past.
_Avoid_: Canonical transaction, imported projection

**Canonical assertion**:
An append-only, provenance-bearing claim that a source, derivation, or person supports exactly one explicitly typed canonical revision, relation, observation, identity, or governed field. Assertions from different origin streams may coexist only after integration admission has produced a valid contract-defined value; current projections use declared precedence, and supersession occurs only within a continuous same-origin claim lineage.
_Avoid_: Mutable canonical field, source record, cross-origin overwrite

**Assertion lifecycle transition**:
An append-only, knowledge-time event that observes, supersedes, withdraws, or restores support within one continuous, origin-specific Assertion lineage without mutating its prior Assertions or typed financial revisions. Repeated evidence for an unchanged claim adds provenance rather than another value revision; transitions never represent transaction cancellation, refund, reversal, deletion, or a cross-origin overwrite.
_Avoid_: Mutable assertion status, financial event, duplicate unchanged assertion, conflict resolution

**Canonical admission boundary**:
The integration contract and sync preflight must resolve and validate every required candidate before it can become a Canonical Assertion; an indeterminate, unsupported, or mutually incompatible candidate cancels the attempted Source Capture, emits an operational error, and does not proceed into canonical storage or projection. Required canonical classifications never use `unknown`, while an unsupported optional fact is omitted rather than represented by an unknown assertion.
_Avoid_: Persisted conflict candidate, last-write-wins, silent fallback

**Deposit verdict**:
What a deposit source's financial admission decides for one Source Capture: commit it as a deposit capture, or commit only its source evidence because the source cannot prove the capture's financial facts. The admission returns the verdict and owns every rule that chooses between the two, such as a capture with no rows or a capture blocked only by unproven authority; a capture it may commit neither way is refused with its diagnostics instead of returned (ADR 0130).
_Avoid_: Admission status, blocked result, workflow source-only fallback

**Canonical financial commit**:
The indivisible visibility boundary that admits one complete Source Capture and makes its Source Records, canonical identities and facts, Assertion lineage, and affected current projections durable together. A failed admission, processing run, or Contract Purge exposes none of its partial financial effects; Sign-in Details, Integration configuration, and non-financial preferences are operational state outside this boundary.
_Avoid_: Partial Capture commit, eventually consistent projection, cross-store financial write

**Canonical knowledge point**:
The single recorded knowledge position shared by every fact, Assertion transition, provenance link, and projection change in one Canonical Financial Commit. Knowledge points have a strict local order independent of wall-clock ties or reversal; backfilled financial facts retain the later knowledge point at which they were admitted rather than being backdated to their effective time.
_Avoid_: Per-row import time, financial effective time, wall-clock-only ordering, backdated knowledge

**Current financial projection**:
The deterministic, disposable selection of the presently authoritative canonical revisions, Observations, Statements, and user-governed fields under declared Assertion precedence and Source Authority Routing. It becomes visible in the same Canonical Financial Commit as the facts that change it, contains no independent financial authority, and can be rebuilt completely from the immutable write model. A projection-rule change builds and validates one complete replacement while the prior projection remains readable, then switches atomically so consumers never observe a mixed generation.
_Avoid_: Mutable source of truth, runtime consumer interpretation, eventually consistent read model

**Historical financial projection**:
A query-time reconstruction from immutable canonical facts and Assertion lifecycle using an explicit financial-time cutoff, knowledge-time cutoff, or both. Backfilled facts participate according to their effective time but remain absent from knowledge-time views before their `recorded_at`; precomputed daily snapshots never replace this dual-time history.
_Avoid_: Current projection snapshot, import-time history, backdated knowledge

**Canonical query boundary**:
The exclusive read boundary through which product consumers request a Current Financial Projection, a cutoff-qualified Historical Financial Projection, or Lineage Inspection. Consumers never select Assertion precedence, Source Authority Routing, latest Observations, lifecycle effects, or integration-specific Source Record payloads independently, and missing canonical data never falls back to legacy or product-specific financial rows.
_Avoid_: Direct write-model query, consumer-specific precedence, source-payload calculation, product fallback

**Canonical reset**:
A deliberate, resumable replacement of all existing financial state, Preview Financial Data included, with an empty validated canonical store, preserving only Preserved Operational Configuration and Manual Assets and rebuilding financial knowledge through new contract-compliant collection. It happens once at a legacy cutover or whenever a person triggers it from Settings (「重置帳本」 → 「金融機構的財務資料」); legacy stores and downloads are discarded without migration or quarantine, and ordinary restarts never fall back to prior data.
_Avoid_: Canonical reset cutover, financial data erasure, 刪除所有帳戶資料, 刪除所有財務資料, legacy migration, compatibility backfill, dual read, partial history carry-forward

**Preserved operational configuration**:
The non-financial local state carried across a Canonical Reset: Sign-in Details, enabled-integration configuration and schedules, Statement Selections, exchange-rate reference data, onboarding completion, and user-interface preferences that neither assert a financial fact nor identify a canonical Financial Account. Preserving it authorizes future collection but never preserves Source Connection identity, Source Sync State, Captures, provenance, user financial classifications, or other financial history.
_Avoid_: Migrated financial state, preserved canonical identity, retained sync cursor

**Canonical recollection readiness gate**:
The acceptance gate that every preserved enabled integration and every advertised supported source can populate an empty canonical store through versioned, fixture-tested contracts and valid durable admission evidence. It checks new collection rather than legacy parity, and gates completion rather than the start of canonical-only implementation.
_Avoid_: Post-reset disabled surprise, partial integration rollout, legacy migration readiness, best-effort contract

**Post-reset recollection**:
The normal per-integration synchronization that repopulates an empty canonical store after a Canonical Reset. It begins only after the local cutover commits, follows the existing authorization, scheduling, OTP, retry, and error-notification behavior of each enabled integration, and never participates in cutover success or replays legacy downloads. Until valid new Captures arrive, affected financial views show an explicit empty or awaiting-collection state rather than legacy values.
_Avoid_: Cutover-time remote dependency, legacy replay, placeholder financial value, all-integrations transaction

**Source assertion**:
A Canonical Assertion for a fact explicitly supported by a Source Record, including a contract-versioned translation or conservative parent mapping only when it preserves the source field's declared semantics without adding an OctopusBeak inference. The original source value and crosswalk version remain in provenance, and its lifecycle stays independent of parser interpretations or user corrections.
_Avoid_: Derived assertion, user assertion, imported projection

**Derived assertion**:
A Canonical Assertion produced when a parser, normalization, enrichment, or reconciliation rule adds an OctopusBeak interpretation not explicitly claimed by the source, such as inferring personal purpose from MCC, merchant name, free text, invoice items, or combined fields. It retains its producer and rule version; a newer derivation may supersede an older one in the same claim lineage without claiming that the source evidence changed.
_Avoid_: Source fact, user correction, unversioned inference

**Derived assertion lifecycle**:
The append-only result of an atomic, successful, complete-scope Import Run for one producer, subject, field, and rule lineage: a changed supported value supersedes the prior Derived Assertion, an explicitly unsupported optional fact withdraws it, and an unchanged value only gains run provenance. Failed or partial runs change no assertions or projections, and one producer never supersedes another producer's lineage.
_Avoid_: Missing-output withdrawal, partial commit, cross-producer overwrite

**Derived enrichment admission**:
The producer-version-specific gate that emits exactly one optional Transaction Kind, Personal Category, or Counterparty enrichment Assertion only when its versioned and fixture-tested mapping or calibrated confidence threshold supports a unique result. Scores may remain lineage metadata but are never canonical values or comparable authority across producers; a low score, tie, unsupported result, or missing output emits no Assertion, and Automatic Enrichment Authority Routing never ranks candidates at runtime.
_Avoid_: Global confidence scale, low-confidence canonical value, candidate persistence, score-based producer priority

**User assertion**:
A Canonical Assertion recording a person's explicit correction or choice for a user-governed field, including actor, decision time, and optional rationale. It may take precedence in the current projection or be withdrawn so projection falls back to the next valid assertion, but never rewrites or supersedes Source or Derived Assertions.
_Avoid_: Source correction, destructive override, silent preference

**User-governed field**:
A registered, typed descriptive or organizational field such as display name, category, tag, or note for which the first version permits a User Assertion to control the current projection. The field set is defined by the product contract rather than arbitrary user keys or JSON values. Source financial amounts, currencies, directions, dates, lifecycle states, balances, holdings, Statement totals, and membership are not user-governed; suspected errors may be annotated but do not enter financial calculations as corrected facts.
_Avoid_: Source financial fact, statement selection, silent calculation override

**Entity field assertion**:
A Canonical Assertion about one descriptive or lifecycle field of a durable entity such as a Financial Account, Institution, or Security, allowing the current entity projection to combine independently sourced claims without whole-entity revision. A field change does not change canonical identity or relocate historical relationships.
_Avoid_: Whole-entity snapshot, identity remapping, mutable entity row

**Identity admission**:
The integration contract must establish one immutable source-scoped identity from integration namespace, source connection, stable source key, and identity epoch for every admitted source occurrence before a Source Capture is accepted. The first version provides no cross-source merge, split, relink, or Identity Correction capability; a contract later found wrong purges and recollects the affected scope rather than remapping it.
_Avoid_: Provisional identity, manual merge, silent account-id rewrite

**Identity epoch**:
A contract-declared fence within which stable source keys share one uniqueness scope, normalization, and subject meaning and may therefore continue a source-scoped identity across Captures. A new connection or any change to key scope, normalization, reuse rules, or identified subject starts a new epoch that never reconciles with the old one; non-identity parser, mapping, or enrichment changes only advance contract or rule version.
_Avoid_: Contract version, source revision, cross-epoch match

**Contract purge**:
The atomic hard deletion of a prevalidated ownership closure containing all Captures and dependent Records, identities, Assertions, revisions, relationships, sync state, and projections in an affected integration namespace, source connection, product stream, contract version, or identity epoch after an admitted contract is proven wrong. The closure must not cross into another source scope or shared operational configuration; any unexpected external reference aborts the purge. It is an exceptional replacement for correction lineage in the first version: only scope, reason, counts, fingerprint, and other non-financial operational audit metadata remain, the old contract and epoch are disabled, and recovery requires recollection under a new version or epoch.
_Avoid_: Assertion withdrawal, partial row deletion, cross-source cascade

**Canonical deletion completion**:
The point at which a committed Contract Purge, Canonical Reset cleanup, or separately specified user deletion makes the removed financial data unreachable from every application query, projection, lineage, and recovery path. A resumable local storage scrub may follow to clear database and journal remnants, but the product does not claim forensic erasure from operating-system snapshots, external backups, or storage-device internals.
_Avoid_: Assertion withdrawal, query-hidden archive, forensic erasure guarantee, backup deletion

**Source authority routing**:
A versioned, immutable contract-defined assignment of exactly one authoritative integration, connection, product stream, and producer to each projection input scope at one Canonical Knowledge Point, preventing duplicate financial facts without merging source-scoped identities. Missing or overlapping routes fail admission or projection rebuild rather than invoking runtime priority, except where Direct source precedence decides between a direct and an intermediary source; route changes create new knowledge and Historical Financial Projections retain the route valid at their cutoff. Another source may serve a different stream, but no fuzzy or user-selected reconciliation moves facts between identities.
_Avoid_: Cross-source deduplication, identity merge, last-write-wins

**Automatic enrichment authority route**:
A versioned projection assignment of exactly one Source or Derived producer for an optional Transaction Kind, Personal Category, Counterparty participation, or display field in a declared subject scope. It is consulted only when no active User Assertion is permitted and present for that field; missing output yields absence, while overlapping authoritative producers fail admission or projection rebuild rather than being ranked by recency or confidence.
_Avoid_: Latest enrichment wins, confidence auction, cross-producer supersession, user financial authority

**Account display group**:
A user-governed presentation grouping that may place multiple source-scoped Financial Accounts together without changing identity, relocating facts, deduplicating transactions, or authorizing their values for aggregation. It may be renamed or removed independently of all source evidence.
_Avoid_: Canonical account, reconciliation group, calculation authority

**Source assertion lifecycle**:
The append-only, provenance-bearing history `observed`, `revised`, `withdrawn`, and `restored` describing what a source asserts about a canonical projection. Only an explicit source tombstone, absence from a comparable contract-declared complete scope, or proof from the source's own captures that the claim only repeats another one may withdraw a claim, and later reassertion of the same stable key may restore it; users cannot initiate either action, and neither action implies refund, reversal, cancellation, deletion, or Contract Purge.
_Avoid_: Economic transaction status, incomplete-scope absence, user withdrawal, contract purge

**Import run**:
A processing execution that reads Source Records and evaluates one declared complete subject, field, producer, and rule-lineage scope under identified parser and rule versions. It becomes visible only when the entire output succeeds and atomically updates its Derived Assertions and Current Financial Projection; failed or partial output leaves the prior complete result unchanged and produces only operational failure audit. Initial required mapping failure cancels its attempted Source Capture, while reprocessing an accepted Capture never creates source evidence, Source Assertions, or Observations.
_Avoid_: Source capture, financial event

**Evidence replay boundary**:
The first version can re-evaluate derivation and normalization only from fields retained in compact Source Records; it does not preserve raw artifacts or promise to replay extraction from historical files, responses, or pages. An extraction-contract change that needs discarded source content requires a new source collection and cannot retroactively reinterpret the old capture.
_Avoid_: Raw archive, artifact blob, full extraction reproducibility

**App data cleanup**:
A maintenance action a person starts from Settings (「清理應用資料」) that removes Source Record copies equal to the copy before them and returns unused ledger storage to the disk. No Current Financial Projection, Historical Financial Projection, or Lineage Inspection answer changes, so it is not a deletion of financial data and moves no data version. It may first take a Cleanup Backup.
_Avoid_: Compaction (in product copy), purge, reset, data deletion, cache clearing

**Cleanup backup**:
A whole copy of the ledger as it was just before an App Data Cleanup, kept beside the ledger for a bounded time so a person can go back to it if the cleanup caused a problem. At most one exists; it expires on its own, and a person may remove it earlier. It is not an export, an archive, or a general backup of the App.
_Avoid_: Ledger export, snapshot, archive, automatic backup, damaged-ledger backup

**Cleanup restore**:
A person's choice to put a Cleanup Backup in the ledger's place, returning collected financial data and Manual Assets to their state just before that App Data Cleanup and losing what was added since. It uses the backup up, and it cannot bring back data a Canonical Reset removed, because the reset removes the backup.
_Avoid_: Rollback, undo cleanup, ledger import, rebuild

**Canonical retention**:
Accepted Captures, compact Records, identities, revisions, Assertions, transitions, provenance, Statements, and Measurement History have no time-based expiration and remain available for Historical Financial Projection, Lineage Inspection, and deterministic rebuild until an explicit Contract Purge, Canonical Reset, or separately specified user data-deletion action removes them. Disconnection, configuration change, Assertion withdrawal, or loss of current authority never implies deletion; only operational checkpoints, staging data, logs, and retired projections may have bounded retention.
_Avoid_: Rolling financial TTL, disconnect-as-delete, projection compaction, expired lineage

**Canonical schema evolution**:
A monotonic, forward-only versioning policy in which semantics-preserving structural changes migrate transactionally before the canonical writer and query boundary open, while projection-only rule changes rebuild and atomically switch a shadow projection generation without rewriting canonical history. A model change that requires identity, effective-time, or evidence facts the retained data cannot prove must purge and recollect the affected contract or identity epoch, or perform a Canonical Reset when the incompatibility is global; migrations never invent missing facts, downgrade schemas, or let an older application write a newer database.
_Avoid_: Best-effort backfill, invented evidence, in-place projection rewrite, schema downgrade

**Taxonomy package**:
The repository-authored, fixture-tested bundle that immutably defines one version of Transaction Kind, Personal Category, or Counterparty Role codes, parentage, semantics, applicability, localization keys, and producer compatibility. CI rejects cycles, missing parents or labels, duplicate codes, illegal applicability, mutation or deletion of published definitions, and invalid producer output; one source generates runtime types, validators, localization references, and transactional canonical seed migrations. Packages ship only inside an immutable Desktop Release, never as a remote hot update, and installing a version makes its codes available without reclassifying old Assertions.
_Avoid_: Runtime-editable enum, remote taxonomy update, duplicated hand-written registries, automatic historical rewrite

**Canonical entity lineage**:
The required relationship from a canonical entity to the source records that support it. Direct source facts may inherit this relationship without duplicating provenance for every field.
_Avoid_: Import timestamp, source filename only

**Field provenance**:
The evidence and transformation metadata required for an inferred, normalized, or user-asserted canonical field, including its field path, value origin, supporting evidence, and applicable rule version. Confidence is recorded only when the derivation can support it.
_Avoid_: Entity lineage only, fabricated probability

**Canonical value origin**:
The classification `source_fact`, `parser_inference`, `normalized_projection`, or `user_assertion` that states how a canonical value was established. A user assertion coexists with source evidence and never rewrites an immutable source record.
_Avoid_: Verified boolean, importer name

**Balance observation**:
A balance measurement associated with a financial account and typed according to its actual meaning, such as ledger balance, available balance, credit limit, or amount due. It requires provenance plus contract-established effective, observation, and recording times so it can support historical valuation. A source-reported transaction `balance_after` may support a derived post-transaction ledger observation only when the contract establishes its effective ledger point or ordering; it is never presented as a real-time provider balance, and incomplete transaction history never synthesizes an account balance.
_Avoid_: Current account field, transaction amount, assumed live balance

**Current-state provider snapshot**:
A Balance or Holding Observation returned by a provider endpoint whose verified response semantics describe an instantaneous account state at the provider's response time. That provider-origin time may establish the observation's financial effective time, but this meaning does not extend to historical statements, delayed settlement data, or an endpoint without verified current-state semantics.
_Avoid_: Collection-time snapshot, historical statement, delayed-settlement effective time

**Current-state snapshot capture**:
The one step that turns a bank's raw evidence of a Current-state provider snapshot, deposit balance or credit-card used credit, into staged balance items. It records when the run observed the provider response, accepts it as a Verified provider response with strictly decoded evidence, parses it with the bank's row parser, matches each row to an admitted financial capture, assembles the capture envelope and its content hash, and admits and keys each item through its staging kind: a deposit by the capture's stream and source account, credit-card used credit by its capture id. The bank still decides how to reach the evidence, how to read its rows and their effective time and scope day, and its identity check and digest namespaces.
_Avoid_: Current balance reader, per-bank balance staging, per-bank capture assembly, index-keyed balance item

**Verified provider response**:
The transport facts of one provider response (address, request method, status, content type, cache policy and provider date) after they match what the source declares for that endpoint, together with the time the run observed the response. One module accepts every provider response a Source Capture is read from, Current-state snapshots and statement history alike: it verifies the response, then strictly decodes its evidence, and a source's parser receives the evidence only from it. A bank's row parser reads these facts only from the verified provider response. The provider date may establish effective time; the observed time never does. Reads with no HTTP response, such as DOM scraping or an app protocol's own transport, are outside it.
_Avoid_: Provider response envelope, per-bank header check, per-bank reply checker, provider-supplied observed time

**Provider response check**:
One named check a provider response must pass before a parser reads it, such as `response-endpoint` or `evidence-json`. A failed check names itself, so the failure diagnostic says which check rejected the source without carrying the message.
_Avoid_: Snapshot check (for a check that also covers history reads), validation failure message

**Provider response reader**:
The one step through which a run obtains every provider response it reads: it waits for the declared response that the source's action triggers, checks the response's transport facts before reading its body, reads the body only while the run continues, records the run's observed time (for evidence the source read earlier and accepts later, such as an account list a snapshot reuses, the run-clock instant it was read), and accepts it as a Verified provider response inside the validation of whoever owns the read. A bank never builds one: each verified product is handed its own, so a refused response is always that product's validation failure; an Attached preview product is handed a Source reader, and a response it refuses fails that preview product as a validation failure; a read a source makes before any product collects goes through the Source reader. The bank decides only which response it declares, which action triggers it, and which request the response must answer.
_Avoid_: Provider reply reader, per-bank response adapter, per-bank header read, wall-clock observed time, collector-assembled reader

**Source reader**:
The Provider response reader that carries no product validation: the one a source uses before any product collects, such as fetching its session or signing in, the one each Attached preview product reads through, and the one a product reads through when it keeps a refused response and decides later, inside its own validation, whether that refusal fails it.
_Avoid_: Unvalidated reader, session reader, product-less validation

**Measurement history**:
The append-only sequence of Balance or Holding Observations created for distinct source-side measurement evidence with a contract-established effective time. Reprocessing the same Source Capture does not create another observation, while a measurement whose effective time cannot be established fails integration admission rather than entering history.
_Avoid_: Mutable current measurement, inferred effective date, transaction history

**Measurement effective time**:
The required financial time at which an integration's verified source contract says a Balance or Holding Observation applies, preserving the precision and time-zone semantics the contract can support. A Current-state provider snapshot may use its provider-origin response time for this purpose; if that evidence is missing or invalid, or the endpoint is not verified as instantaneous, the attempted Source Capture is cancelled. Collection, recording, file, and import times never substitute for it.
_Avoid_: Observation time, recording time, parser guess

**Canonical temporal requirement**:
Each fact type declares effective time as required or not applicable rather than exposing a universally nullable field: Transactions, Statements, Balance and Holding Observations, and Account lifecycle facts require their contract-defined financial date or time, while purely descriptive names, labels, and notes use mandatory recording time without financial effective time. Missing required temporal evidence cancels the attempted Source Capture, and recording or observation time never fills it.
_Avoid_: Universal nullable effective-at, descriptive-field effective date, inferred timestamp

**Canonical financial revision**:
An immutable, internally complete version of a financial fact whose required values are admitted and superseded as one coherent unit, while its Assertion lineage records origin, producer, supporting evidence, and knowledge time without turning each required financial field into an independently drifting claim. Transactions, Statements, and corrected Observations retain their specialized revision rules; independently governed descriptive fields continue to use field-level Assertions.
_Avoid_: Mutable financial row, generic field-value bag, partial financial revision, duplicated assertion payload

**Observation revision**:
An append-only correction lineage used only when an integration's verified source contract establishes that later evidence corrects the same source-side measurement. A new collection, a matching effective time, or reprocessing the same Source Capture is not by itself a revision; parser reinterpretation instead produces a versioned Derived Assertion.
_Avoid_: New observation, duplicate import, parser reinterpretation

**Financial transaction**:
A source-scoped canonical projection of a monetary event associated with a Financial Account, identified within one integration namespace, connection, product stream, stable source key, and identity epoch and traced to its Source Records. Occurrences from another integration or connection never share its identity; an integration unable to determine the key uniquely fails admission rather than creating a candidate or duplicate merge.
_Avoid_: Cross-source transaction, import record, statement line

**Transaction kind**:
A stable, hierarchical machine classification of what financial operation one Financial Transaction represents, independent of its account-relative direction, posting status, personal purpose, Counterparty, and Transaction Relations. The first-version registry contains the parents `purchase`, `transfer`, `payment`, `cash`, `income`, `receipt`, `fee`, `interest`, `tax`, `refund`, `reversal`, `adjustment`, `loan`, and `investment`, with registered children for internal/external and investment transfers; bill, credit-card, and loan payments; cash deposit/withdrawal; employment, business, pension, benefit, rental, reward, dividend, and investment-distribution income; bank, card, loan, and investment fees; earned/charged interest; payment/refund/withholding tax; loan disbursement; investment buy/sell/short/cover/reinvestment trades; and supported corporate actions. An Assertion uses the most specific contract-proven code, may stop at a valid parent such as `transfer`, and retains its taxonomy version; child codes must aggregate safely to their parent, localized labels never establish identity, and changing an existing code's meaning requires a new taxonomy version. Transaction Kind is optional enrichment unless an integration contract declares it necessary to interpret a particular record kind, such as an investment trade whose buy or sell semantics govern quantity and cash effects; an absent optional kind is not stored as `unknown` or `other`, while an unresolved required kind cancels the attempted Capture. `receipt` is a Derived fallback for an inflow whose economic purpose is not proven; it is not income and may later be superseded by a more specific evidence-backed kind. For an asset-account outflow, evidence-backed `transfer.*`, `payment.*`, `cash.withdrawal`, and `investment.*` kinds take precedence; an ordinary non-investment outflow otherwise falls back to `purchase`, while an evidenced `fee.bank` remains a fee and follows the current Spending policy. `transfer.internal` may exist from source proof about one transaction without another observed transaction; a `transfer_counterpart` Relation additionally requires both canonical endpoints and contract-proven linkage. Refund and reversal Kinds may likewise stand alone, while their Relations require proof of the original transaction.
_Avoid_: Personal category, merchant type, transaction direction, posting status, relation

**Transaction kind derivation evidence**:
The evidence policy for a Derived Transaction Kind: an explicit source code or fixed label such as 「自轉」 or 「複委託扣／入」 is sufficient, as is a traceable relation between known owned accounts with exact amount and currency, opposite directions, and close financial dates. A provider-verified source grammar that combines a payment channel with an explicit credit-card-payment label can establish `payment.credit_card` without a matching Statement; issuer text and trailing references remain opaque. A matching Statement establishes it too: a deposit outflow whose exact amount and currency equal a Credit Card Billing Statement's total or its minimum payment, dated from the Statement's issue date through its due date, is a card bill payment when no other Statement figure matches it; any other partial amount proves nothing. A Preview card statement with a closing date or cycle end takes part in the same match, from that date through its due date, as preview-derived evidence. A complete counterparty account value that the source's contract normalizes to the number of another of the person's own connected deposit accounts establishes `transfer.internal` on a row that no other evidence decides, so a settlement or loan label keeps its more specific Kind. On the named account, the only transaction at most 3 days away with the same amount and currency and the opposite direction gets the same Kind; when several qualify, none does. A masked account value never establishes either. A provider-verified source action that explicitly denotes a loan payment can likewise establish `payment.loan` without identifying the particular Loan Account. On a credit-card account, the issuer's own label on an inflow, such as 網路繳款 or 自動扣繳, 沖正, or 現金回饋, establishes `payment.credit_card`, `reversal`, or `income.reward`; a word a merchant name may also hold, such as 繳費 or PAYMENT, does not. Any other card inflow, a 退貨 or 刷退 included, keeps `refund` from direction alone, which no report treats as proof without a refund Relation or Spending's refund recognition. A card outflow whose whole label, apart from a bracketed reference, is the issuer's own interest or fee line, such as 循環利息, 年費, 國外交易服務費 or 滯納金, establishes `interest.charged` or `fee.card`; a merchant name that merely holds such a word, such as a shop's 會員年費, does not. Any other card outflow keeps `purchase` from direction alone. On an investment or loan account, the action or event its writer records establishes the Kind, and its description never does: a buy, sell, corporate action or dividend gives `investment.trade.buy`, `investment.trade.sell`, `investment.corporate_action` or `income.dividend`, and a loan payment, disbursement, interest or fee gives `payment.loan`, `loan.disbursement`, `interest.charged` or `fee.loan`. Credit-card and loan-payment Relations are separate claims that require evidence for their specific endpoints. An opaque bank note or numeric reference cannot establish either meaning by its shape or exact value. Generic labels such as 「轉帳」 or 「買入」 alone do not prove self-transfer or investment funding. A bank's own fixed label is read by the account's Institution, not by the source that reported the row, so it reads the same on that bank's accounts an Intermediary source reports. A bank label is matched whole: a currency exchange such as 手機換匯 establishes `transfer.internal`, a settlement such as 複委託 or 交割股款 establishes an investment transfer by direction, an inflow 配息 or ticker 息 line establishes `income.dividend`, and an inflow 存款息 or 活存息 establishes `interest.earned`. Fubon's and HNCB's fixed labels count only in the direction the bank writes them, and only where every other rule leaves the direction fallback or a weak transfer (ADR 0173). Fubon's 行動跨轉 outflow and its CD轉收 or 匯入款 inflow establish `transfer.external`, its 轉支 outflow and HNCB's 網路轉 a bare `transfer`, and a 繳費 outflow at either bank or HNCB's 線上繳 `payment.bill`; a grammar, label or keyword that already decides the row, such as Fubon's card-bill grammar or a note naming a loan, tax or salary, keeps its Kind. A source payload's field names are never words: only its text values are read.
_Avoid_: Generic-keyword certainty, merchant-name inference, direction-only transfer proof

**Match evidence rejection**:
A person's User Assertion that one transaction's match-derived Kind evidence does not hold: a Statement figure match, an own-account number match, or the named account's counterpart that such a match chose. The transaction then takes the Kind its remaining evidence gives, its bank label's or the direction fallback, and counts again wherever that Kind counts. A rejection holds for the transaction until the person withdraws it: after a Statement figure rejection no Statement figure, canonical or Preview, proves it a card bill payment, and after an own-account rejection it is neither a naming row nor any row's counterpart. A withdrawal makes the transaction eligible again but restores no particular pairing; a naming row that chose another counterpart meanwhile may then have two candidates and choose neither. A bank's fixed label and a provider-verified grammar are not matches and cannot be rejected. A person still never sets a Kind: a rejection only removes one piece of evidence.
_Avoid_: Kind override, manual Kind, user classification

**Personal category**:
A product-managed, typed, versioned classification of the personal-finance purpose assigned to a Financial Transaction or invoice item. The first version publishes only the top-level codes `food_and_groceries`, `dining`, `alcohol_and_tobacco`, `clothing_and_footwear`, `housing_and_utilities`, `household_goods_and_services`, `healthcare`, `transportation`, `travel`, `information_and_communication`, `recreation_sports_and_culture`, `education`, `personal_and_family_care`, `insurance`, `taxes_and_government`, `gifts_and_donations`, `work_and_business`, and `interest_and_fees` (利息與手續費, added by ADR 0141); income, transfer, payment, and fee semantics remain Transaction Kinds. The Kind alone derives `interest_and_fees` for `interest.charged`, `fee.bank`, `fee.card`, and `fee.loan`, as a Derived Assertion that names the Kind it read. Detailed children are added only when a non-overlapping definition, actual use case, contract fixtures, and safe parent aggregation exist, never as speculative placeholders. Each target has at most one current category; absence is presented as unclassified without storing an `uncategorized`, `general`, or `other` value, while a transaction spanning several purposes uses a complete Category Allocation rather than unordered multiple categories. Source and Derived Assertions may propose registered categories, an active User Assertion takes display and analytical precedence without overwriting them, and clearing it falls back to the currently routed automatic producer. First-version users cannot create, rename, move, or delete taxonomy nodes; personal organization uses Transaction Tags. Every Assertion retains taxonomy ID, version, and exact code; code meaning and parentage are immutable, additive children do not rewrite ancestors, deprecated codes remain historically readable but unavailable for new Assertions, and reclassification requires a new evidence-backed Source or Derived Assertion rather than migration by label or old category. Personal Category is independent of Transaction Kind and Counterparty: the same merchant may serve several purposes, and the same purpose may contain purchases, fees, refunds, or other kinds.
_Avoid_: Transaction kind, merchant identity, source description, tag

**Category applicability**:
A versioned compatibility rule permitting Personal Category only for `purchase`, general or bill/loan `payment`, `fee`, charged `interest`, payment/refund `tax`, `refund`, `reversal`, and explicitly registered descendants. Transfer, cash movement, income, earned interest, credit-card payment, loan disbursement, investment, and adjustment Kinds reject Source, Derived, or User Categorization; an absent Kind cannot be replaced by Category, though one complete producer may admit a compatible Kind and Category together. Tags remain available for non-category organization.
_Avoid_: Category-as-kind, categorized cash withdrawal, categorized card payment, user financial reinterpretation

**Category allocation**:
An immutable, atomically versioned analytical distribution of one Financial Transaction's exact booked amount across two or more Personal Categories. Every component has a non-negative exact amount and the set may participate in aggregation only when its amounts reconcile completely in the booked currency, or through explicit conversion evidence, to the unchanged Transaction amount. Invoice-item categories may derive an allocation only after the invoice-to-transaction identity and complete amount reconciliation are established; otherwise item classifications remain separate enrichment.
_Avoid_: Multiple category labels, transaction amount correction, partial allocation, guessed remainder

**Current categorization**:
The mutually exclusive current analytical treatment of one Financial Transaction, or one e-invoice item under ADR 0038, as one Personal Category, one complete Category Allocation, or absence. An active complete User Categorization takes precedence over the one Source or Derived result selected by Automatic Enrichment Authority Routing; switching between single and allocated modes supersedes the prior mode atomically, and clearing the user lineage returns to the currently routed automatic result. A failed or partial Import Run preserves the prior automatic categorization, while a successful complete-scope run that proves prior reconciliation unsupported withdraws the whole allocation and never retains a partial component or guesses a single category from it.
_Avoid_: Simultaneous single and allocated category, partial split, run-failure withdrawal, implicit category fallback

**Relation-backed categorization**:
A versioned Derived Categorization for a refund or reversal that inherits an original transaction's Current Categorization only when a valid `refund_of` or `reversal_of` Relation makes the inheritance safe. A full reversal or a partial refund of a single-category original may inherit, while a partial refund of an allocated original requires its own complete evidence-backed or User Allocation and never receives a proportional guess. Changes to the original categorization or Relation cause a successful complete-scope producer to supersede or withdraw the inherited result; failed runs preserve the prior result, and a refund's own User Categorization remains authoritative.
_Avoid_: Source category copy, fuzzy refund match, proportional allocation guess, orphaned inherited category

**Unclassified presentation bucket**:
The query-time sum of transactions, or purchase-basis Spending purchases whose Purchase category is absent, that satisfy a report's independent financial inclusion rules but have no categorization at the requested Canonical Knowledge Point. It is never a taxonomy code or Assertion target, remains unavailable for user selection, participates in report totals and classification-coverage metrics, and receives the whole transaction amount when no complete Category Allocation exists.
_Avoid_: `other` category, persisted unknown, dropped amount, partial-allocation remainder

**Purchase-basis spending**:
A view of consumption organized by the purchase rather than bank posting, in which unmatched invoices also contribute spending and an evidence-linked or user-confirmed invoice/payment pair contributes only the bank debit amount in its currency while source financial records retain their own identities, dates, and amounts. Source-proven purchase refunds reduce spending in the refund occurrence period without requiring a link to the original purchase; a missing purchase or refund occurrence date may use an explicitly labeled bank posting date, replaced when a reliable occurrence date becomes available. A loan's interest or fee counts too, as a bank-only purchase on its effective date, although its Loan Account books it as an inflow; it never pairs with an invoice, and the loan principal, disbursement, and deposit-side repayment stay out (ADR 0141). A bill payment (`payment.bill`) counts, because a bill is consumption; a transfer of any Kind does not, because it has no merchant or item and the money moved is often spent later from another account (ADR 0173).
_Avoid_: Booked outflow total, bank posting month as purchase month

**Purchase category**:
The query-time Personal Category reading of one purchase-basis Spending purchase (ADR 0038): a bank-only purchase reads its transaction's Current Categorization, an invoice-only purchase reads its invoice items as one agreed code, an exact split, or Unclassified, and a linked purchase prefers user over automatic and then transaction over items, splitting only when items reconcile exactly to the counted bank amount. It is never stored and never becomes a transaction Category Allocation.
_Avoid_: Invoice category, stored purchase category, guessed split

**Spending category group**:
A presentation-only rollup (ADR 0038) of every Personal Category code into exactly one of the groups the Spending page shows (餐飲, 日常, 交通, 購物, 居家, 休閒, 其他). 其他 holds registered codes outside the six named groups, `interest_and_fees` among them, and is distinct from the Unclassified presentation bucket. Cash flow groups its outflows by the same groups.
_Avoid_: Category code, taxonomy node, uncategorized

**Spending deduplication link**:
A revocable, traceable report-level association identifying one invoice and one payment transaction as evidence of the same purchase in the first version, established automatically only by reliable source evidence or otherwise by explicit user confirmation; similarity alone cannot establish it. The user-facing action that explicitly confirms this association is called **Pairing** (「配對」). The association follows legitimate revisions of the same source identity without renewed confirmation, preventing duplicate recognition under the spending policy without merging canonical identities or rewriting source financial facts.
_Avoid_: Canonical identity merge, source-confirmed Transaction Relation, automatic fuzzy deduplication

**Possible duplicate spending**:
An unconfirmed report-level indication that separately included records may represent the same purchase. Both amounts remain included until a spending deduplication link is established, with the records marked as possible duplicates and the total marked as including items awaiting confirmation.
_Avoid_: Confirmed duplicate, canonical identity conflict, automatic exclusion

**Purchase record**:
One row of purchase-basis spending, identified by its purchase id: a linked invoice/payment pair (`link:`), an invoice-only purchase (`invoice:`), a bank-only purchase (`transaction:`), or a counted refund (`refund:`). It carries its counted amount, its occurrence date, its Purchase category, and its source views. The Purchase report builds every record under one set of rules (ADR 0076): a linked record never carries pending candidates, a record with a transaction names its payment source, and only an active refund with an amount and an occurrence, of a transaction Direct source precedence does not cover, counts and replaces its transaction's bank-only record.
_Avoid_: Spending row, transaction record, purchase line

**Purchase search**:
A text query over Purchase records, scoped to the shown month unless the person widens it to all months. The query splits on spaces into words. A record matches when each word appears in its invoice seller name or bank description, or equals its counted amount, or when the words left over all appear in one of its invoice items. Comparison ignores letter case and full-width versus half-width forms. A search never changes a record's amount, category, or inclusion.
_Avoid_: Item search, invoice search, activity search

**Matched item**:
An invoice item of a record found by Purchase search that holds every search word the record's seller name, bank description, and counted amount did not; when those cover every word, any of its items holding one of the words. It is shown under its record with the quantity, unit price, and amount the invoice reports, without inferring one from the others, and never adds a record to Spending or removes one from it.
_Avoid_: Search hit, line match, item result

**Purchase search summary**:
The totals above Purchase search results, covering everything the list covers (the same month or day, category, and words), not only the loaded page. It always gives the number of matching purchases, manual expenses included, and their counted amount per currency, with the possible-duplicate caveat when it applies. When the search has Matched items it also gives how many purchases hold one, their item amounts summed as the invoices list them (a matched discount line subtracts; a discount line without the search words is left out, and the summary says so), their quantities summed only when every matched item with a positive amount has a whole quantity, and unit prices per distinct matched item name: the most recent, lowest, and highest unit price above zero of the items with that name, where names compare as a search folds them, trimmed, with runs of spaces read as one, and a name with no such price is left out. Summed item amounts are what invoices list and never stand in for the counted amount.
_Avoid_: Item total as spending, search total, price history

**Pairing decision**:
One confirm, deny, or revoke of an invoice/payment pair, applied in one write transaction together with the change it makes to purchase-basis spending: the pair's Purchase records before and after the write, and the summary delta between them. A denial changes no record's amount, date, or category, so its delta is empty.
_Avoid_: Report patch, targeted patch, summary-line rebuild

**Financial report inclusion**:
A versioned query policy that determines whether and how a Financial Transaction participates in a financial total from account type, direction, Transaction Kind, relations, posting status, Statement facts, and other admitted financial semantics before consulting Personal Category. Category, Tags, Counterparty display, alias, and notes may organize an included amount but never admit, exclude, or change it; if a report requires an absent optional Kind, the query returns an explicit eligibility coverage gap and affected amount rather than silently counting, dropping, or persisting an `unknown` status.
_Avoid_: Category-controlled cash flow, tag exclusion, silent incomplete total, user financial override

**Cash flow**:
The Financial page, shown as 「收支流水」, that answers where a person's money went: every counted inflow and outflow of canonical Financial Transactions in a period, per currency and never converted, under its own Financial report inclusion version. It is distinct from purchase-basis Spending: a card purchase counts when charged, a credit-card or internal-transfer payment between owned accounts does not count, and inflows group by income Transaction Kind while outflows group by Spending category group. Moving money between a person's own holdings does not count: loan principal payments and disbursements, investment contributions and withdrawals, and cash withdrawals; interest charged and fees count as outflows. Nothing on an investment account counts, whatever its Kind: its funding account already holds each cash effect, so a dividend counts once, through its bank credit. Two MaiCoin inflows are the exception, because no funding account holds them: a reward, and a crypto deposit that no other imported account uniquely sent, count as income at the TWD value MAX's daily close gives (ADR 0146). A loan's interest and fees count once, as outflows from the Loan Account, although that account books them as inflows; the deposit debit that repays the loan stays out as principal, even when its label reads as interest, once a loan repayment relation names it (ADR 0138). Spending counts the same loan charges, so for one period and currency the two pages' 利息與手續費 totals agree (ADR 0141). An external or unspecified transfer (`transfer.external` or bare `transfer`) counts, as 轉帳支出 or 其他轉入, until a Cash-flow transfer link shows it moved between the person's own accounts. A bank label's `payment.bill` is weak the same way, because a 繳費 label also covers a card bill (ADR 0173). A refund reduces the outflow of its category rather than counting as an inflow. Manual Account transactions count with a manual marker, and Preview Financial Data never enters it.
_Avoid_: Spending, income statement, net flow page

**Unresolved cash-flow kind**:
The Cash flow bucket for a transaction whose absent Transaction Kind leaves its inclusion undecided, unless its account already decides it, as an investment account does. A MaiCoin reward or crypto deposit that counts as income but has no admitted TWD valuation yet joins it too, as a row of the current UTC day does until its day closes (ADR 0158). It is shown with its count and amount beside inflow and outflow and joins neither, rather than being counted by direction or dropped.
_Avoid_: Unknown kind, uncategorized, other outflow

**Cash-flow transfer link**:
A revocable, report-level association between an outflow and an inflow in two of a person's accounts, possibly from different sources, that Cash flow shows as one internal transfer, called 「轉帳配對」 in the UI. Reliable evidence such as evidence-backed `transfer.internal` or `payment.credit_card` Kinds on both sides with equal amount and currency on dates at most 3 days apart, where that pair is each side's only candidate, establishes it automatically. When such evidence-backed sides compete, because one side has several such candidates, the pair whose two reported times are closest is established, provided no other competing pair is as close and neither side also has a weak or fallback candidate; otherwise none is. Both sides are already out of inflow and outflow, so this choice decides only which two transactions show as one transfer, never a total. Similarity alone only proposes a candidate that the person confirms, and reported times only rank such candidates. A candidate needs equal amount and currency, opposite directions, and two owned non-preview accounts; the person may also pair two such transactions themselves. A confirmed or manual link keeps a side out of inflow and outflow when that side has only a fallback Kind (`purchase` or `receipt`, or a card inflow's `refund` by direction), or the weak keyword-based `transfer.external` or bare `transfer` or a bank label's `payment.bill`, and its counterpart has such a Kind or an evidence-backed `transfer.internal`, which is already out. A card bill payment is the one other counterpart that proves the move: when one side is on a deposit account and the other on a credit-card account, an evidence-backed `payment.credit_card` on either side lets the link keep the other, weak or fallback, side out. Any other evidence-backed Kind, such as an `income` Kind, decides its own side and keeps the other side counted; such a link changes nothing and is not a pair in the transfer note. A confirmed link whose sides are no longer both counted, or no longer meet these rules apart from the date window, is suspended: it changes nothing and blocks nothing until they do again, and the person can still revoke it. It never becomes a Transaction Relation or merges identities. A currency exchange link, called 「換匯配對」 in the UI, is a Cash-flow transfer link whose sides are in different currencies, so their amounts never match: it is established automatically when both sides carry a bank's exchange label and an evidence-backed `transfer.internal` Kind, sit at the same Institution, move in opposite directions on the same date, and are each other's only such candidate. Two deposit transactions in different currencies, in opposite directions, in two owned accounts, at most 3 days apart, at least one of them carrying an exchange label and neither decided by its own evidence as anything but an internal transfer, are only proposed as a candidate; the person may also pair two transactions in different currencies themselves, under the same exclusion rules. It shows in the Cash flow of both currencies, apart from same-currency pairs and with the rate its two amounts imply, stated as one unit of the costlier currency, and counts in neither.
_Avoid_: Transaction relation, cross-source deduplication, transfer match

**Unpaired internal transfer**:
A transaction whose evidence-backed `transfer.internal` Kind already keeps it out of inflow and outflow, but that no Cash-flow transfer link names, because its counterpart is in an account the person has not connected or cannot otherwise be paired. Cash flow lists such transactions for information only, so a large amount never disappears silently; they are not a task, and pairing one changes no total.
_Avoid_: Pending transfer, missing pair, unmatched transfer

**Classification coverage**:
A query result describing how much of a financially included result set has a Current Categorization and how much falls into the Unclassified Presentation Bucket at the requested Canonical Knowledge Point. It is computed from Assertions selected by the query rather than persisted as transaction status, so changing a knowledge cutoff, report scope, or successful enrichment result reproduces the corresponding coverage without rewriting financial facts.
_Avoid_: Categorization status row, `unknown` category, cached authority

**Report eligibility coverage**:
A query result identifying the count and amount of otherwise relevant Financial Transactions for which a report's versioned inclusion policy lacks a required admitted semantic, such as an optional Transaction Kind that the source did not provide. It reports that the financial total cannot yet be claimed complete; it never resolves the gap by guessing, silently excluding the amount, or storing a conflict or unknown status on the transaction.
_Avoid_: Silent report omission, guessed kind, persisted eligibility status, partial truth presented as complete

**Current transaction enrichment**:
A rebuildable query projection that returns the route-selected Transaction Kind, mutually exclusive Current Categorization, all typed Counterparty Participations, selected display label and its origin, and active Transaction Tags at one Canonical Knowledge Point. Every selected value retains its exact taxonomy version, Assertion origin, and provenance; the projection creates no second history because its authority remains the underlying Canonical Financial Commits and Assertion Transitions.
_Avoid_: Mutable enrichment source of truth, duplicated event log, UI-side precedence, untyped enrichment payload

**Enrichment knowledge time**:
The Canonical Knowledge Point at which a Transaction Kind, Personal Category, Category Allocation, Counterparty display, alias, or Tag Assertion became known, changed, or was withdrawn. These descriptive and organizational facts inherit the Financial Transaction's financial date for period membership but never receive a separately backdated financial `effective_at`; current-knowledge reports may reorganize old transactions, while a knowledge cutoff reproduces what the product displayed at that earlier point.
_Avoid_: Backdated user category, enrichment effective date, category-changing transaction time

**User categorization scope**:
The explicit set of Financial Transactions, invoice items, or complete Category Allocations selected by a person for one category operation. A single or bulk action creates a User Assertion for every named target but never becomes a merchant-name, Counterparty, or future-transaction rule; reusable automatic user rules require a separate versioned producer and precedence specification outside the first version.
_Avoid_: Always categorize merchant, implicit future rule, fuzzy bulk scope, alias-based categorization

**Counterparty**:
An optional evidence-backed party participating in a Financial Transaction, typed by its role such as merchant, marketplace, payment platform, financial institution, income source, government, or person. A transaction may retain several typed Counterparty Participations, while Current Projection chooses one reproducible display Counterparty from Transaction Kind and contract-defined role precedence without deleting or authorizing the others. A Counterparty Reference may be reused across transactions only when its source or enrichment producer supplies a stable entity key within that producer namespace; an explicitly provided and contract-validated registered identifier such as a Taiwan seller business number may identify the reference only inside that scheme and producer scope. Different producers never merge references by name, and without a stable key the transaction retains only a transaction-scoped display Assertion. First-version reference descriptions are limited to display and legal names; mutable web profiles, logos, contact details, geolocation, opening hours, inferred corporate groups, and unused source fields are not promoted or retained speculatively. Display normalization may be superseded without changing Financial Transaction identity, while similar names, company groups, user guesses, and a matching Institution label never establish shared identity. A Merchant is one Counterparty role rather than a universal transaction field; transfers, cash activity, and other transactions may have no merchant.
_Avoid_: Personal category, raw transaction description, canonical Institution identity, guaranteed merchant

**Counterparty participation**:
An immutable, provenance-bearing association between one Financial Transaction and one transaction-scoped or producer-scoped Counterparty in exactly one registered role, retaining its observed name, optional Counterparty Reference, and optional typed source classification scheme/code. Several participations may coexist, such as marketplace, underlying merchant, and payment platform; an unsupported role is absent rather than stored as `other`, and selecting one participation for display never merges identities or changes financial semantics.
_Avoid_: Single merchant field, display-name identity, institution merge, personal category

**Merchant classification**:
An optional source- or producer-scoped scheme and code, such as an evidence-backed ISO 18245 merchant category code, describing a merchant's business activity rather than the purpose of one purchase. It may support a versioned Derived Personal Category but never becomes that category directly, and unsupported addresses, store metadata, websites, logos, or external company information are absent from the first-version canonical projection.
_Avoid_: Personal category, merchant identity, transaction kind, guessed business profile

**Counterparty display override**:
A User Assertion that changes only presentation, either for one Financial Transaction or as a shared alias on an existing producer-scoped Counterparty Reference. Transaction-specific text takes precedence over a reference alias and the routed Source or Derived display, while a reference alias is unavailable without a stable producer key; neither scope changes the selected participation, role, identity, Personal Category, Transaction Kind, or similarly named Counterparties.
_Avoid_: Merchant merge, fuzzy bulk rename, identity correction, category override

**Transaction display label**:
The current user-facing title selected in order from a transaction-specific User override, the selected Counterparty's User alias, its routed Source or Derived display name, and finally the Financial Transaction's source description. The query returns the selected origin and keeps `display_counterparty` absent when it falls back to transaction text, so a readable label never fabricates Merchant identity or authorizes grouping by similar strings.
_Avoid_: Description-as-merchant, display-name identity, fuzzy merchant grouping, hidden label origin

**Transaction tag**:
A reusable user-owned entity applied independently of Transaction Kind, Personal Category, and Counterparty to organize Financial Transactions for a person's own context, such as reimbursable, travel, or renovation. Its stable local ID is separate from a renameable display label whose normalized current form is unique in the user scope; each transaction association has its own User Assertion lifecycle, removal withdraws only that association, and ordinary tag deletion archives the entity while preserving history unless a separate user-data deletion applies. Source and Derived producers cannot create or apply Tags, and a Tag carries no financial calculation, identity, authority, or source meaning.
_Avoid_: Personal category, source classification, financial fact, transaction relation

**Transaction occurrence matching**:
The contract-defined reconciliation of repeated Source Record occurrences to one stable Financial Transaction identity within the same integration namespace, connection, product stream, and identity epoch. The mapping must be unique and versioned; an explicitly established Indistinguishable Occurrence Group may preserve distinct Group Slots without claiming individual historical continuity, while unresolved ambiguity outside that contract cancels the attempted Capture.
_Avoid_: Cross-source match, content-hash identity, ambiguous merge

**Indistinguishable occurrence group**:
A source-scoped group of transaction occurrences whose contract-defined distinguishing evidence is identical. Its completeness establishes the number of occurrences, but does not prove which individual occurrence in one capture corresponds to an individual occurrence in another.
_Avoid_: Duplicate import, one transaction, cross-source group

**Group slot**:
A distinct occurrence position within an Indistinguishable Occurrence Group that preserves its transaction count without asserting individual historical continuity. It is separate from the position of a row in a page or query result.
_Avoid_: Provider transaction ID, global row sequence, proven individual identity

**Collection period**:
The dates a Verified product queries before a Source Capture: a look-back and the widest provider request it declares, ending on the Asia/Taipei date when the product first asks, which the Product collection run keeps for that product (ADR 0077). A Collection period chooses what to query before a capture; a Query bucket records what a capture queried.
_Avoid_: Date range input, query window, today's range

**Query bucket**:
One source-side interval that a Source Capture queried, such as a billing statement period, the unbilled listing, or a timeline month, including a month the provider returned only in part. An admitted occurrence lives in the Query Bucket of its most recent inventoried capture, and its absence is evidence only when a later complete capture queried that same bucket.
_Avoid_: Page, grid tab, statement file

**Query inventory**:
The complete set of Query Buckets one Source Capture queried, empty buckets included, in one of two shapes: a statement grid (fixed billed periods plus the unbilled listing) or a month timeline. It decides which prior occurrences a capture is expected to contain and never participates in occurrence identity.
_Avoid_: Bucket list, completeness flags, coverage summary

**Billed monotonicity**:
The promise of a statement or month Query Bucket that, each time it is queried again, an occurrence group's billed members never decrease. An unbilled member appearing beside them is not a violation; a billed member that disappears or reverts to unbilled is.
_Avoid_: Billing progression, Fubon billed guard, no-unbilled rule

**Cross-source transaction separation**:
Financial Transactions from different integrations or source connections always retain separate identities, even when they appear to describe the same real-world event. Source authority routing prevents double use in projections; the first version performs no cross-source reconciliation, fuzzy deduplication, or user merge.
_Avoid_: Shared transaction identity, fuzzy auto-merge, user merge

**Transaction revision**:
An append-only canonical version created when strong source linkage establishes that changed evidence describes the same financial transaction. It preserves the stable financial-transaction identity, the prior revisions, supporting source records, and rule provenance; without strong linkage the changed record creates a separate transaction, while pending-to-posted remains a relation between two transactions rather than an ordinary revision.
_Avoid_: In-place transaction overwrite, guessed correction, pending-to-posted mutation

**Transaction amount**:
The required non-negative monetary magnitude actually booked to the financial account, paired with its required currency and an account-relative transaction direction. A currency inferred from an account or collection workflow remains explicitly marked with its provenance; a source record without a usable booked amount or currency is not promoted to a financial transaction.
_Avoid_: Signed cash flow, currency-free number

**Transaction currency**:
The required denomination of the account-booked transaction amount, established in order from an explicit source-row value, a currency-specific Source Capture scope, or a versioned fixed-currency Integration contract. A financial account's default currency is not transaction evidence, and a Source Record without traceable currency evidence remains outside the complete financial-transaction projection.
_Avoid_: Account default currency, display currency, unsupported currency guess

**Exact monetary value**:
A lossless, normalized decimal magnitude paired with an explicitly identified denomination; numerically equal values have one canonical equality representation regardless of source padding or display precision. Canonical amounts and rates never use binary floating point, while source formatting remains in the immutable Source Record and display rounding never changes the underlying value. Fiat denominations use ISO 4217, and any non-ISO denomination belongs to a distinct controlled scheme rather than masquerading as an ISO currency. Money compares and groups by its trimmed, upper-cased currency, so a stored `twd` and `TWD` are one denomination while the stored value stays as reported. Canonical equality and keys use the reduced amount, with no trailing zero digits; a keep-scale display total that shows the decimals its sources reported is a distinct operation and never decides equality.
_Avoid_: Floating-point money, universal cents integer, formatted source text as calculation input, case-sensitive currency comparison

**Original transaction amount**:
An optional non-negative amount and currency in which a merchant, counterparty, or source originally denominated a financial transaction before conversion into the account-booked transaction amount. It preserves the source denomination but never replaces the amount used to reconcile the financial account.
_Avoid_: Canonical transaction amount, display-currency conversion

**Transaction conversion**:
Optional provenance-bearing conversion evidence connecting an original transaction amount to its account-booked transaction amount, with explicit base and quote currencies and a separate conversion date when known. A source-reported rate and a rate implied by the two amounts remain distinct and must pass a versioned rounding contract; inconsistent required evidence fails Capture admission, while an unsupported optional conversion is omitted rather than silently explained as a fee or filled from a later market rate.
_Avoid_: Bare exchange rate, current market conversion, inferred foreign fee

**Transaction direction**:
The required classification `inflow` or `outflow` describing money crossing the boundary of the financial account: deposits, refunds, and liability payments enter an account, while withdrawals, card purchases, and loan disbursements leave it. Every Supported Source Integration defines and tests one total, versioned mapping from its signs and debit/credit fields; a conflicting, indeterminate, or unsupported value cancels the attempted Source Capture. A credit-card row whose amount is exactly zero moves no money and has no direction; every credit-card source leaves it out instead of failing, after its other fields pass the same checks, and any completeness count still counts it (ADR 0169).
_Avoid_: Amount sign, debit-or-credit column, unknown canonical direction, balance effect, net-worth effect

**Transaction effective date**:
The required local calendar date selected deterministically for ordering, period queries, and reporting, paired with a required basis of `occurred`, `authorized`, `posted`, `accounting`, or `inferred`. It selects the first available basis in that order after source fields have been mapped to their semantic roles; the underlying date observations remain separate, and a UTC storage anchor defaulted from a date-only value never claims that its local-midnight time was source reported.
_Avoid_: Import date, assumed midnight timestamp, only source date

**Transaction date observation**:
A provenance-bearing occurrence, authorization, posting, or accounting date/time for a financial transaction, retaining its source-local calendar value, precision, and time origin. Current Integrations normalize otherwise unzoned values with `Asia/Taipei`; a date-only value may use local midnight as a UTC storage anchor only when marked with `date` precision and `defaulted_local_midnight`, so the anchor is never presented as a source-reported event time.
_Avoid_: Exact timestamp for every date, system-timezone conversion, billing-statement date

**Transaction posting status**:
The required account-ledger booking classification `pending` or `posted`: pending evidence describes authorization, an expected entry, or a reserved amount not yet booked, while posted evidence establishes that the Institution recorded the entry in its account ledger. Each Supported Source Integration defines and tests a total, versioned mapping per Source Record kind; a missing, indeterminate, or unsupported source status is an integration contract error that cancels the attempted Source Capture rather than producing `unknown`, while billing, payment-network settlement, payment, refund, reversal, and source-removal semantics stay separate.
_Avoid_: Billing status, unbilled-as-pending, payment-network settlement, transaction kind, source removal

**Credit card transaction detail**:
An optional, non-independent extension of a financial transaction belonging to a `credit` / `credit_card` financial account. It holds evidence-supported credit-card specifics such as Card Instrument, optional `unbilled | billed` billing status, Billing Statement membership, original-currency and FX data, installment detail, and source payment status without acquiring a separate identity or lifecycle; unsupported optional facts are absent rather than `unknown`.
_Avoid_: Credit card transaction entity, statement line, financial transaction

**Transaction relation**:
An optional, provenance-bearing, immutable typed relationship between two non-identical Financial Transactions within one contract-provable Source Connection, with each endpoint valid in its own Identity Epoch; the endpoint epochs need not be equal, and the relation never reconciles or merges their identities. Its endpoints and type are created only from explicit source evidence or a validated uniquely deterministic integration contract and never change in place; withdrawal and restoration affect its Assertion support. Users cannot establish financial relations; unsupported optional relations are absent, and admitted relations never merge or delete transactions, impose a global one-to-one constraint, or invent amount allocations.
_Avoid_: Transaction identity merge, cross-epoch identity reconciliation, user financial assertion, ambiguous match

**Transaction counterparty account evidence**:
Source-backed evidence that a Financial Transaction names a payer, payee, collection, or other participant account distinct from its own Financial Account. Its transaction role is `originator` or `beneficiary`; an evidence-supported `loan_repayment` purpose is independent of its optional `loan_contract` or `shared_collection` scope. When the Institution supplies a complete account value, the local canonical evidence retains the exact source value, its contract-normalized value, a comparison digest, Institution code, roles, and lineage; a masked value does not establish exact account identity and remains a contract gap requiring an explicit decision before implementation continues.
_Avoid_: Transfer-from field, transfer-to field, inferred full account, masked-account identity

**Verified repayment destination**:
A source-evidenced destination account or collection account that the Institution accepts for loan repayment. It may identify one loan or be shared by several loans, so it establishes repayment purpose but identifies a specific loan only when the source contract proves that narrower scope.
_Avoid_: Assumed destination, always-loan-exclusive account, free-text account hint

**Repayment mandate evidence**:
Source-backed evidence that a funding Financial Account is authorized to pay one or more loans or Verified Repayment Destinations. The mandate establishes an account relationship rather than proving every outflow; an individual repayment requires a contract-supported Institution-generated note or transaction code, and a multi-loan mandate resolves to exact relations or a Loan Repayment Settlement Group from the complete history without arbitrary pairing.
_Avoid_: Every-outflow repayment inference, transaction relation by current setting alone, user-entered purpose

**Repayment mandate validity**:
The source-evidenced interval during which Repayment Mandate Evidence may support repayment resolution. Source-provided effective and end dates define the interval; a current-state page without those dates proves validity only at its observation time and is never applied retroactively by itself. Repeated observations may establish only their observed continuity, while older transactions require their own contract-supported Institution-generated transaction note or code and the applicable date-and-amount contract.
_Avoid_: Retroactive current-setting inference, unobserved continuous mandate, timeless mandate snapshot

**Loan repayment settlement group**:
A provenance-bearing relationship grouping one or more depository outflow Financial Transactions with one or more loan-payment Financial Transactions when verified repayment evidence establishes their collective settlement but cannot establish arbitrary one-to-one endpoint pairings. Principal, interest, and fee amounts attached to a loan transaction may participate in reconciliation but are never group members or relation endpoints. The group preserves known transaction membership and total without inventing allocation, ordering, or pairwise precision; an exact Transaction Relation is used when the source evidence can identify both transaction endpoints.
_Avoid_: Amount-component endpoint, arbitrary pairwise match, transaction merge, inferred allocation

**Loan repayment relation evidence**:
The evidence hierarchy by which an Institution-provided transaction identifier, authorization identifier, or explicit cross-reference that binds both transaction endpoints admits an exact relation without requiring complete surrounding history. A Verified Repayment Destination establishes repayment purpose but does not by itself identify a transaction pair; it requires sufficient captured coverage to resolve exact endpoints or collective settlement membership. Only when no repayment destination is obtainable may a Human-attestation contract use the combination of date, amount, and a live-verified stable Institution-generated loan-note pattern. Date and amount alone produce neither a canonical relation nor a retained match candidate; a unique supported mapping admits an exact relation, while collectively established but pairwise-indistinguishable membership uses a Loan Repayment Settlement Group rather than an arbitrary pairing.
_Avoid_: Date-and-amount candidate, user-authored note, generic cross-Institution keyword, arbitrary unique match

**Loan repayment date contract**:
The Institution- and page-specific mapping, verified from live behavior and sanitized fixtures, that declares which depository accounting or transaction date may be compared with which loan transaction or posting date and what settlement lag that source evidence supports. Complete retained history may be inspected to discover lag behavior, but no universal same-day or plus-or-minus-two-day window authorizes admission across Institutions.
_Avoid_: Universal date window, collection-time proximity, unexplained nearest-date match

**Loan repayment amount reconciliation**:
The evidence-preserving comparison of depository outflows with loan-payment amounts or component totals after repayment-purpose account evidence has established eligible membership. Amount equality is not a prerequisite when stronger account or transaction linkage identifies the relationship; any difference remains unexplained unless source conversion, fee, or allocation evidence establishes its meaning, while the no-account fixed-note fallback requires its contract-defined exact same-currency amount rule.
_Avoid_: Amount-only match, unexplained fee inference, invented allocation, silent FX assumption

**Loan repayment relation resolution**:
The repeatable canonical processing that runs after any relevant depository or loan Capture commits, evaluates the complete retained history of that Source Connection, and admits supported exact relations or Loan Repayment Settlement Groups without duplicating their endpoint Transactions. It is independent of an all-statements task-run boundary, so a later standalone Capture may complete relationships against earlier canonical history.
_Avoid_: Same-run-only matching, duplicate counterpart transaction, task-run relation identity

**Loan repayment relation lifecycle**:
The append-only support history through which a later successful complete Relation Resolution may supersede a current Loan Repayment Settlement Group or exact Transaction Relation with a better-supported exact relation or group without rewriting or deleting the earlier judgment. Newly available bounded history may therefore change the current projection while preserving the prior result and provenance for audit. An unchanged result adds provenance rather than another relationship, while a failed resolution changes neither existing support nor the current projection.
_Avoid_: In-place relation rewrite, historical judgment deletion, duplicate unchanged relation, failure withdrawal

**Loan repayment relation completeness**:
The bounded-completeness requirement that every Capture and Relation Resolution scope whose output relies on matching, uniqueness, or collective membership has contract-proven complete coverage for the Institution-visible interval: the available, requested, and actually completed ranges plus successful pagination are recorded without claiming lifetime history. An Institution-provided identifier or explicit cross-reference that directly binds both transaction endpoints may establish their exact relation without complete surrounding history; a repayment destination, note, date, or amount that still requires endpoint inference may not. Account-backed resolution searches all retained history without a fixed day window, but missing pages or incomplete required overlap prevent a uniqueness claim. A failed component, incomplete page range, missing transaction, or partial all-statements result never proves that a prior relationship is absent and changes no current relationship; withdrawal requires explicit source lifecycle evidence, endpoint withdrawal, Contract Purge, or stronger replacement evidence from a successful complete resolution.
_Avoid_: Lifetime-completeness claim, missing-as-unrelated, partial-run withdrawal, failed-component empty result

**Pending-to-posted transaction relation**:
A directed `pending_to_posted` Transaction Relation from a separate pending Financial Transaction to its posted Financial Transaction when explicit source linkage or a validated, versioned source-specific contract establishes the pairing. Each transaction retains its identity and evidence, an unmatched pending transaction remains independent, and similarity alone establishes no relation, revision, merge, or reason to delete the pending transaction.
_Avoid_: Pending-to-posted mutation, transaction revision, fuzzy confirmed relation, pending deletion

**Transaction refund relation**:
A `refund_of` Transaction Relation from a separately booked return of value to an earlier Financial Transaction that remains an economic event. A refund may be partial, and multiple refunds may refer to the same original transaction; similar descriptions, opposite directions, equal amounts, or nearby dates alone establish no relation.
_Avoid_: Reversal, cancellation, original-transaction deletion, fuzzy confirmed relation

**Transaction reversal relation**:
A `reversal_of` Transaction Relation from a separately booked compensating transaction to the Financial Transaction whose economic effect it corrects or voids. It is distinct from a refund because the original event is being undone rather than followed by a later return of value; source wording or amount-and-date similarity alone establishes no relation.
_Avoid_: Refund, cancellation, source withdrawal, fuzzy confirmed relation

**Transfer-counterpart transaction relation**:
A semantically symmetric `transfer_counterpart` Transaction Relation connecting the separate account-side Financial Transactions of one movement between Financial Accounts, never merging them or treating physical endpoint ordering as money direction. A pair involving a `credit / credit_card` or `loan` account is interpreted as a credit-card or loan payment from account types, transaction directions, Transaction Kind, and source evidence rather than a product-specific exact-relation type; pairwise-indistinguishable loan repayment membership uses a Loan Repayment Settlement Group. A source-reported payment with no observed other side remains a source fact.
_Avoid_: Cross-account transaction merge, transfer deduplication, credit-card-payment relation type, loan-payment exact-relation type, inferred missing counterpart

**Installment transaction relation**:
A directed `installment_of` Transaction Relation from a Financial Transaction representing an installment to an evidence-backed original Financial Transaction. A source-reported installment sequence or plan detail without an observed original transaction remains Credit Card Transaction Detail rather than causing OctopusBeak to invent the missing transaction or relation.
_Avoid_: Inferred original transaction, installment-plan entity without evidence, relation from sequence text alone

**Transaction removal**:
A source-sync assertion that a previously projected transaction is no longer present in that source's current result. It is not evidence by itself of a refund, reversal, or cancellation of the underlying monetary event.
_Avoid_: Refund, reversal, deleted source record

**Transaction cancellation**:
An explicitly source-reported outcome that a pending authorization or other unposted transaction will not proceed to posting. In the first canonical model it remains a provenance-bearing source fact rather than a posting status or Transaction Relation; disappearance, withdrawal, or a missing posted counterpart never establishes cancellation, while a separately booked compensating movement is evaluated as a refund or reversal.
_Avoid_: Source withdrawal, cancelled posting status, inferred cancellation, refund, reversal

**Credit card billing statement**:
An evidence-gated, settled billing-cycle summary for a credit-card financial account, created only when an integration's verified contract can establish its source identity and settled billing-cycle semantics. Its period, issue and due dates, totals, minimum payment, and transaction membership belong to the Statement rather than becoming transaction date observations; ambiguous same-period candidates are excluded by the integration rather than admitted for canonical conflict resolution.
_Avoid_: Unbilled transaction list, transaction date, transaction export, source capture

**Statement revision**:
An append-only correction lineage created only when an integration's verified contract proves that the source reissued or corrected the same Statement through stable identity, revision, or replacement semantics. Each revision immutably owns its source-reported totals, dates, and membership pinned to the specific Transaction Revisions used by that statement version, so later transaction changes cannot rewrite old billing history. A different billing cycle creates a new Statement, and the first version does not allow a User Assertion to choose between ambiguous Statement candidates.
_Avoid_: New billing cycle, same-period guess, user-selected source revision

**Statement document**:
A provider-issued statement file, such as an official PDF, retained as a source record rather than treated as a canonical billing statement by its file form alone.
_Avoid_: Credit card billing statement, CSV transaction export

**Local-first AI financial assistant**:
An assistant that lets a person use a locally available language model to explore their trusted financial overview, learn from it, and assess trends and risks with traceable external information. Product and technical boundaries—including privacy, model providers, advice, and external-information handling—are defined by an implementation-ready specification before build work begins.
_Avoid_: Cloud financial advisor, autonomous investment manager

**Personalized financial decision support**:
Evidence-backed explanation, scenario comparison, and risk identification based on a person's trusted financial overview. An unlicensed product limits this to general education, descriptive analysis, and user-directed simulations; actionable recommendations about individual securities or portfolio changes require a licensed investment-advisory route or accountable licensed partnership. It distinguishes sourced facts, model inference, uncertainty, and suggestions, and never executes trades or presents a buy-or-sell conclusion as certain.
_Avoid_: Automated investment advice, autonomous portfolio management

**Unlicensed general financial decision support**:
The first-release product route that provides financial facts, descriptive risk analysis, general education, and user-directed simulations without selecting or recommending an action on an individual security or portfolio. Licensed investment advice or an accountable licensed partnership is a later, separate product stage.
_Avoid_: Unlicensed investment advice, robo-advisor lite

**User-defined financial policy**:
A threshold, target, constraint, or scenario assumption explicitly chosen by the person. The system may calculate and explain deviations from it, but does not choose the policy, convert a simulation into an instruction, or treat a general educational benchmark as the person's target.
_Avoid_: AI-recommended allocation, inferred investment policy

**Financially neutral product revenue**:
First-release software purchase or subscription revenue that is not linked to a financial product, issuer, referral, transaction, asset ranking, or model output. Sponsored placement, transaction-linked compensation, issuer commissions, and paid product promotion are excluded.
_Avoid_: Financial-product monetization, recommendation revenue

**Paid operational value**:
The time and maintenance burden removed by reliable collection automation, model catalog management, maintained external-data access, and scheduled risk monitoring. Financial analysis and conversation are core product capabilities; payment is for dependable ongoing operations, not for a particular investment answer.
_Avoid_: Paid investment answer, advice subscription

**Fact clarification**:
A free capability that helps a person inspect, question, and understand traceable financial facts, calculations, data gaps, and evidence without turning them into an investment instruction.
_Avoid_: Financial recommendation, portfolio diagnosis

**Intent clarification**:
A free conversation that helps a person articulate and restate their own goals, constraints, time horizon, and risk concerns. The assistant does not select a goal, infer a financial policy, or translate the clarified intent into a security trade or portfolio instruction.
_Avoid_: AI-selected goal, inferred risk profile

**Licensed advice stage gate**:
The separate product stage required before any actionable personalized recommendation about an individual security or portfolio may be offered. It requires written Taiwan regulatory counsel review of actual product outputs, an investment-advisory licence or accountable licensed service provider, and the applicable suitability, disclosure, contract, complaint, recordkeeping, and algorithm-governance controls.
_Avoid_: Advice feature flag, disclaimer-based approval

**Local financial data boundary**:
The privacy boundary under which financial accounts, identifiers, transactions, and positions remain on the person's device and may be observed by an authorized local agent when relevant. Authentication secrets are never placed in agent context. Open-weight models process financial data locally; external information is brought onto the device, while outbound discovery queries are minimized and de-identified. Any future cloud-model mode is separately enabled and discloses the data sent for each use.
_Avoid_: Local-only product, anonymous financial data

**Authentication secret**:
A login password, one-time code, session token, cookie, API key, credential answer, or equivalent material that can authenticate as the person. It is never exposed to a model or agent tool, even when other financial data is locally observable.
_Avoid_: Financial account identifier, account data

**Source device registration**:
The sign-in setting action in which the person makes a supported source trust this installation's device identity, typing any one-time code the source sends during that action. It is setup, not a workflow stage, so it does not breach ADR 0039; a later run that finds the device untrusted fails with an actionable reason instead of waiting for a person. It is repeated whenever the source withdraws trust, such as when TDCC moves its single trusted device to the person's phone. The registered device identity is an authentication secret, retained across password changes and reset only when the sign-in identifier changes. TDCC (ADR 0041) and Cathay United Bank (ADR 0050) support it. For Cathay, the identity is Cathay's device cookie, kept with the Cathay task's browser state, and registering adds the App's browser as a trusted device on the person's Cathay account, which sign-in settings disclose. One registration runs at a time, and never while that source's run holds its device.
_Avoid_: Workflow OTP prompt, manual verification stage, human assistance

**Authentication certificate file**:
A user-owned certificate file selected for a supported source's authentication flow. The application retains a reference to the original file without copying it, presents only its filename in ordinary UI, and treats its password separately as an authentication secret.
_Avoid_: Sign-in detail, copied certificate, uploaded certificate

**Financial context pack**:
A broad, local view of the trusted financial overview supplied so an agent can understand the person's overall situation. The agent may use authorized tools to inspect any additional non-secret financial detail relevant to a new analytical angle; authentication secrets remain excluded.
_Avoid_: Full credential context, fixed dashboard payload

**External local provider trust**:
The lower trust assigned to a separately installed local model daemon whose version, logs, updates, and model sources are not controlled by the product. It receives financial data only after explicit enablement and disclosure, only over an eligible loopback endpoint, and never receives authentication secrets.
_Avoid_: Built-in provider trust, local-equals-trusted

**Active local generation model**:
The single local model currently allowed to generate responses for the application. Switching may release the previous model and its cache from memory, but does not remove its installed artifact from storage.
_Avoid_: Installed model, downloaded model

**Installed model artifact**:
A model file retained in local storage until the person explicitly removes it. Runtime memory release, provider failure, catalog retirement, application restart, and model switching do not delete the artifact or require it to be downloaded again.
_Avoid_: Loaded model, active model

**Model catalog**:
The product-curated index of candidate, verified, deprecated, revoked, and system-provided models, including their provenance, integrity, licensing, device-fit, and lifecycle records. Membership means the model is visible and governed by the catalog; it does not by itself claim verified behavioral quality.
_Avoid_: Verified model catalog, open model registry

**Verified model artifact**:
An exact, immutable model artifact that has passed every first-release conversation, financial explanation, tool use, evidence synthesis, risk reasoning, context, safety, licensing, integrity, and runtime-compatibility gate. Verification promises complete first-release capability and belongs only to that artifact and evaluation version, not to its model family, provider, another quantization, or an externally managed copy.
_Avoid_: Verified model family, approved brand

**Catalog recommendation**:
A contextual label applied to an activatable catalog model for a particular device and user preference. It is recalculated from current evidence rather than treated as a permanent model rank or a claim of verification.
_Avoid_: Best model, universal default

**Catalog candidate**:
An exact model artifact that has passed the activation safety floor but not the complete first-release capability evaluation. It may use every first-release assistant capability after a one-time disclosure; the status limits the product's quality claim, not the model's functional access.
_Avoid_: Verified model, unsupported model

**Model activation safety floor**:
The deterministic provenance, integrity, format, runtime, host-authority, credential-boundary, and device-preflight checks required before a model artifact may be activated. It verifies App-controlled boundaries rather than model intentions and makes no claim about the model's behavioral safety or financial-assistant quality.
_Avoid_: Full model verification, quality benchmark

**Model verification record**:
A product-published record that binds an artifact hash and evaluation version to the results of the fixed complete-capability process. The first-release app consumes and presents signed records; it does not reproduce the full evaluation or grant verification from user-device results.
_Avoid_: Device benchmark result, community rating

**Catalog retirement**:
The catalog transition that stops recommending a deprecated model artifact while leaving it activatable, or prevents loading a revoked artifact because integrity, security, or licensing requires it. Retirement never deletes an installed artifact; storage removal remains the person's decision.
_Avoid_: Model deletion, automatic uninstall

**Evidence-backed current information**:
Time-sensitive market, policy, and international-event information retrieved for the current analysis with visible source, publication time, and retrieval time. Primary sources take precedence; conflicts, staleness, and missing corroboration reduce confidence or prevent a conclusion. Model training memory is not current evidence.
_Avoid_: Model knowledge, latest information

**Traceable financial computation**:
A deterministic calculation of balances, returns, allocation, cash flow, concentration, or exposure whose method and source records can be inspected. Language models may request and explain these results but do not calculate, overwrite, or become the source of financial facts.
_Avoid_: AI-calculated balance, model-derived financial fact

**Local analysis lineage**:
The on-device record needed to reproduce and inspect an analysis: financial-data snapshot time, deterministic calculation and rule versions, external-source timestamps, model and policy versions, answer or refusal, and user corrections. The person can inspect, export, and delete it; provider diagnostics exclude raw assets, transactions, positions, and complete conversations unless separately and explicitly authorized.
_Avoid_: Cloud conversation history, provider financial log

**Transparent model fallback**:
A pre-authorized switch away from the person's selected primary model only when it is unavailable, unfit for the requested capability, or prohibited by a safety gate. The product identifies the actual provider and model, explains the switch, and discloses what conversation context is transferred; it never silently substitutes an unverified model.
_Avoid_: Automatic model substitution, invisible routing

**Authorized tool request**:
A model-proposed request that the host validates against an allowlist, schema, permissions, sensitivity rules, and resource limits before any tool runs. Models and provider adapters hold no direct ledger, filesystem, network, shell, or application authority; rejected requests remain visible in local analysis lineage.
_Avoid_: Model-executed tool, provider permission

**User-directed source retrieval**:
Retrieval of a URL explicitly supplied or selected by the person, performed by the evidence layer without browser identity, financial context, or provider network authority. Retrieved content remains untrusted, is cleaned and provenance-recorded, and does not authorize following additional links or executing embedded instructions.
_Avoid_: Model web browsing, authenticated browser handoff

**Core user**:
A person in Taiwan who manages at least three bank, credit-card, or investment accounts and is tired of consolidating them manually in spreadsheets. This is the initial audience, not a permanent limit on who OctopusBeak may serve.
_Avoid_: macOS user, all personal-finance users

**Supported source**:
A collection and import integration whose declared Institution and product coverage has been verified for the current Beta. A planned, previously working, or merely registered integration is not a supported source.
_Avoid_: Institution, supported bank, available integration

**Verified source**:
A supported source whose collection has a live-verified source contract and writes Source Captures through canonical admission. It may carry Attached Preview Products, and while it covers an Institution and product, the Preview Source for them is hidden.
_Avoid_: Bank workflow, provider definition, non-preview source

**Supported source name**:
The formal user-facing name of a supported source. In the Traditional Chinese UI, a distinct localized name is followed by its English name in parentheses; brand names without a distinct translation remain unchanged.
_Avoid_: Workflow label, provider code, integration ID

**Source setup guide**:
An always-expanded, source-specific section in credential setup that explains what sign-in details to prepare, the setup steps, and allowlisted official service links. Its copy and links ship with the application instead of loading remotely; detailed certificate-component or API instructions appear here as additional guidance rather than field-level hints.
_Avoid_: Field hint, remote help content, generic learn-more link

**Statement run summary**:
A compact record of one automation task run's statement collection outcome, including each selected statement type's result and the overall outcome based on actual collection and admission results. Partial completion preserves independently complete, successfully admitted data alongside product failures without treating an incomplete Source Capture or a grouped evidence spine as partially admissible. When verified products and Attached Preview Products share a run, the summary covers both and retains their durable outcomes through failure or cooperative cancellation.
_Avoid_: All-products success assumption, partial financial evidence, failure that hides admitted data

**Product collection run**:
The part of one verified source's run that collects and commits each selected product in turn, decides every product's outcome, stops on a refusal, cancellation, uncertain commit or lost session, and then collects the selected Attached Preview Products before ending the run with one Statement Run Summary. The run is bound to its Verified source: the provider, products and selection come from the source's definition and the run input, never from the workflow, which supplies only how to collect each product (ADR 0071).
_Avoid_: Product loop, per-workflow product outcome, attached run

**Product staging**:
The Product Collection Run's acceptance of one commit item from a product's collector. The collector names the item's product label, key, and command; the run adds the source's provider, refuses a command whose text is not intact, refuses an identity already staged, and counts what it accepted.
_Avoid_: Deferred commit items, staging array, collector item count

**Product collection absence**:
A non-failure collection outcome established by explicit source evidence, distinguishing a product the person does not hold from a product with no data in the queried scope. Neither outcome changes Statement Selection or establishes account closure, while navigation, authentication, timeout, and parsing failures establish neither kind of absence.
_Avoid_: Missing-page ownership inference, empty-statement product absence, automatic deselection

**Product collection exclusion**:
A validated observation that a reported account or product entry is outside the admitted collection, with an explicit reason; intentional exclusions such as hidden accounts or unsupported time deposits permit collection to complete with exclusions, while unknown Institution mappings, failed bank updates, nonstandard currencies (including unidentified zero-balance accounts), or unsupported account identifiers mean collection is incomplete. Validated exclusion counts remain part of the Statement Run Summary after handled failures or cooperative cancellation, without proving complete coverage, Product Collection Absence, or successful financial admission.
_Avoid_: Exclusion as product absence, excluded account as admitted account, exclusion count as complete coverage

**Statement collection rerun**:
A new synchronization attempt covering every statement type in the person's current Statement Selection, including after a partially completed run. It relies on existing admission identity and deduplication semantics rather than restricting collection to the preceding run's failed products.
_Avoid_: Failed-products-only retry, resume of an incomplete Source Capture

**External prerequisite**:
A locally installed or user-controlled dependency outside the app that must be available before an automation task can authenticate or collect data, such as a security component, browser extension, or certificate component.
_Avoid_: Credential, workflow error, generic setup

**External prerequisite recovery**:
The user-assisted sequence that restores an unavailable external prerequisite and then makes the affected automation task ready to run again.
_Avoid_: Manual login, automatic retry

**External prerequisite recovery notice**:
A persistent in-app notice attached to a failed automation task run when an external prerequisite can be restored; the affected task supplies the official download link, and the notice directs the person to run the task again after recovery. One notice exists per task and prerequisite, is updated rather than duplicated on repeated failures, and clears only after a successful retry.
_Avoid_: Toast, generic failure alert, OS notification

**External prerequisite signal**:
A structured workflow result that identifies a recoverable external prerequisite instead of requiring the automation server to infer it from an error string.
_Avoid_: Error-text classification, generic failure

**Automation session finalization**:
The act of ending an automation session after the workflow no longer needs browser interaction, including releasing any resources held for it.
_Avoid_: Session close (which names only the graceful close operation).

**Automation task**:
A reusable unit of automation that can be started manually, in a batch, or by its schedule.

**Automation task run**:
One execution attempt of an automation task, including its status, bounded operational events, and any verification stage it waits on. A solver completing that stage continues the same run; retrying an interrupted or failed run starts a new attempt from source collection.

**Scheduled collection**:
The once-daily start, at one time shared by every enabled source, of an Automation Task Run per source through the same queue as Sync all. A scheduled run never waits for a person: a source needing a one-time code or device trust ends with a User-action Failure that directs the person to sign-in settings. Each occurrence ends with one summary notification of what synced, what did not, and what needs the person (ADR 0082).
_Avoid_: Per-source schedule, background OTP prompt, exchange-rate schedule

**User-action failure**:
An Automation Task Run outcome that only the person can resolve, such as an untrusted device, a Full browser not yet downloaded, rejected Sign-in Details, an account restriction, or an outdated provider protocol. A sync's summary notification leads with it and opens where the person resolves it; transient failures are only counted there.
_Avoid_: Transient failure, retryable failure, human assistance

**Session takeover**:
A provider sign-in that ends the person's other session with that provider, such as its phone App, either because the provider allows one session or because the workflow confirms the provider's duplicate-login prompt. Manual and scheduled runs may cause it; sign-in settings disclose it for each source that does. A source can confirm only a takeover prompt it declares beside that disclosure, and only once per sign-in.
_Avoid_: Silent sign-out, account lock, device registration

**Source sign-in**:
The part of a browser-driven Verified Source's run that signs in: it fills the Sign-in Details, completes any Verification Stage, submits, and waits for the signed-in page while classifying every provider dialog and prompt. It alone confirms a Session Takeover prompt, and it turns proven CAPTCHA rejection into a CAPTCHA Retry Trigger (ADR 0061). It hands each provider step a scope bound to this sign-in, and a dialog that ends the sign-in stops the provider's browser work the way cancelling the run does (ADR 0101).
_Avoid_: Login attempt, per-source login helper

**Source site**:
A provider's signed-in website, meaning its frames, its routes and how each product's page is reached, starting where Source Sign-in ends. Each product declares where its page is, and the site reaches it the same way from any signed-in page, while every wait yields to the run's cancellation (ADR 0066).
_Avoid_: eBank page, product navigation fallback

**Automation run event**:
A bounded, sanitized stage update or diagnostic belonging to one Automation Task Run, retained as operational state for progress and failure review. It contains no raw browser response, credential, or process output.
_Avoid_: Log file, raw stdout, source record, financial fact

**Run event outcome**:
What an Automation Run Event says happened in its Workflow Progress Stage: started, advanced, completed, or failed. Completed means the stage finished for the event's scope, the whole run or one statement type; a sub-item finishing inside the stage, such as one account, is advanced. Readers take an event's meaning from its outcome and Run Event Signal, never from its code, which is a diagnostic only (ADR 0059).
_Avoid_: Event code suffix, rejected outcome, cancelled outcome

**Run event signal**:
A named Automation Run Event that a reader needs by name, such as the local solver exhausting its rounds. Each signal fixes its Workflow Progress Stage and Run Event Outcome, so it cannot be emitted at another stage.
_Avoid_: Magic event code

**Failure code**:
The typed reason one Automation Task Run, or one product within its Product Collection Run, failed. It never carries exception text; the run's final outcome still comes from the Active Automation Task Run's decision over its Commit attempts and stop.
_Avoid_: Error message, error string, failure reason text

**Failure classification**:
The single rule that names a Failure Code from the evidence a caller can see, in one order: a thrown typed error, then a source's own error mapping, then a stopped run, then Run Event Signals, then the failed or last operating Workflow Progress Stage. Every caller applies the same order and supplies only the evidence it holds.
_Avoid_: Error mapping, fatal code, per-caller classifier

**Workflow progress stage**:
A meaningful, user-recognizable phase of an Automation Task Run, such as signing in, querying statements, downloading, or preparing results. It describes the work currently underway rather than an individual browser interaction and identifies the selected statement type when work is specific to that type.
_Avoid_: Browser action, verification stage

**Workflow run progress**:
An approximate indication of advancement through a run's Workflow Progress Stages for its selected scope, driven by actual stage advancement rather than elapsed time, that never decreases within the same run, including automatic retries. Only full successful completion represents 100%; partial success, failure, cancellation, or waiting on a verification stage retains the last progress, while a new run starts at zero and activity within a stage does not imply further advancement.
_Avoid_: Time remaining estimate, financial completeness, elapsed-time percentage

**Workflow executor**:
The App-owned production runtime that starts typed workflow definitions, injects their capabilities, supervises their workers, and owns run state and progress events. It injects the existing Canonical Financial Commit capability into financial workflows without granting them a database handle.
_Avoid_: Provider workflow, Libretto CLI command, second financial commit policy

**Host call**:
One request a workflow worker makes of the App host: a run event, a Commit attempt, a Human assistance request, or the TDCC session. Each is declared once in the host-call contract table with its lane, its per-run cap, and whether a stop abandons it; a rotated TDCC session is a one-way host call the host keeps only the newest of (ADR 0072).
_Avoid_: Worker frame, ACK, worker message

**Commit attempt**:
One request an Automation Task Run makes to the Canonical Financial Commit capability, recorded durably before the request starts and settled afterward with a known outcome: completed, failed, cancelled, or refused. A refused attempt is one the App turned away before admission because the run's Collection scope version changed, so it wrote nothing after its earlier receipts. It is the only authority for whether a run's financial writes happened; stage events only report it.
_Avoid_: Commit event, commit stage, financial write

**Commit outcome unknown**:
The terminal state of an Automation Task Run with a Commit attempt that never settled, because the request threw, returned an unverifiable receipt, lost its worker, or outlived the App process that started it. A returned result, even a failed one, is a known outcome.
_Avoid_: Commit failure, partial commit, interrupted run

**Interrupted run**:
An Automation Task Run that the App process ended before the run could, through a quit or a crash, while every one of its financial writes is known. A run with an unsettled Commit attempt is never interrupted, and a workflow worker lost while the App lives is a failure, not an interruption.
_Avoid_: Cancelled run, failed run, partial run

**Browser execution profile**:
A named, versioned browser environment required by an automation source, applied consistently throughout an Automation Task Run. A run uses its selected profile without silently trying alternative profiles when the source rejects access.
_Avoid_: Solver profile, browser engine selection, arbitrary launch settings

**Full browser**:
The complete Chromium build that some Browser execution profiles require because their source refuses the smaller headless shell. The installer does not carry it. The App downloads one pinned build from Google after the person agrees in sign-in settings, and a run that needs it before then ends as a User-action failure (ADR 0182).
_Avoid_: Headless shell, the person's own Chrome, bundled browser

**Active automation task run**:
An Automation Task Run that has not yet reached a terminal outcome, from the moment its task is claimed until its finalization. At most one exists per automation task, and it alone accepts status changes, cancellation, force-quit, and finalization for that run.
_Avoid_: Pending run, running task, in-flight execution

**Workflow execution**:
One start of the provider workflow within an Active automation task run. A CAPTCHA Retry Campaign starts a new one for each round. It owns that start's events, human assistance wait, launched Collection scope version and browser page, and they end with it (ADR 0067).
_Avoid_: Run attempt, round, execution attempt

**Task run plan**:
What an Active automation task run executes with, resolved once when the run leaves the queue: its task, its workflow registration and input builder, its Verified source's verification facts, its launch configuration and verification settings, and its PGlite endpoint. Every round of the run reads the same plan; a task the App cannot run fails when the plan is resolved (ADR 0075).
_Avoid_: Run context, task lookup, launch options

**Automation task run finalization**:
The act of deciding an automation task run's terminal outcome, recording its safe result summary, and ending its active automation session. The Active automation task run decides the outcome from its Commit attempts, its stop, and what its execution observed; a run no live process owns is decided the same way from its stored attempts.

**Automation task run finalization intent**:
The stated outcome and safe result summary that guide how an automation task run is finalized.

**Automation session disposition**:
The decision to retain an automation session for verification or relinquish it after a task run.

**Automation task run force-quit**:
An operator-initiated action that ends a task run immediately, without the cleanup grace an ordinary cancellation allows, including one waiting on a verification stage, and records the run as cancelled.

**Verification target**:
A workflow-declared browser control or verification modal area that the solver route may act on during an automation session. Each target has a workflow-owned semantic identity and current geometry for coordinate mapping. The host acts only on declared targets, and an undeclared control never counts as completed verification.
_Avoid_: Generic editable target, nearest input target

**Verification actor**:
The party that performs a verification target. `solver` is the only actor, in packaged and development builds alike (ADR 0039). A stage with no registered solver route fails closed with `solver-route-unavailable` or `solver-challenge-unsupported`; no stage waits for a person. The retired `human` actor, its per-source environment overrides, and Assist no longer exist.
_Avoid_: Viewer mode, interaction mode, fallback actor, human actor

**Verification completion**:
The condition that permits an automation task to resume after verification. Completion is a solver answer that satisfies the Solve Acceptance Policy, or a declared click the host performs. An independent verification flow additionally needs confirmation from the workflow or host. Login success remains the final correctness check. A solver route that ends without resuming the stage fails the run.
_Avoid_: Input has value means verification succeeded

**Verification context region**:
A workflow-declared visual region around a verification target that holds the challenge instructions and evidence. It is declared contract data, never actionable. The contract still validates the region and its focus reference, but nothing presents it to a person since Assist was removed (ADR 0039).
_Avoid_: Whole-page context, inferred nearest region

**Human assistance contract**:
A structured, persisted description emitted by a workflow when an automation task reaches a verification stage. Despite its name, it is the solver's verification contract, and no person completes it (ADR 0039). It declares the actionable verification targets, the challenge and context regions, and the completion condition that governs resumption. The automation server and task-run persistence are its sole source of truth. The workflow declares each Verification Stage through the Human Assistance Contract API, and the host routes each stage to its registered solver route. While a stage is open the run status is `waiting_for_human`, labeled "verifying" in the UI. A single task run may publish versioned contract updates as the verification flow changes. The contract ends when the workflow succeeds, fails, or is force-quit. The host never infers interaction rules from screenshots, DOM proximity, or log text.
_Avoid_: Screenshot-derived affordance, log-derived interaction contract

**Verification stage**:
A versioned phase of a human assistance contract with a finite allowlist of actionable targets, declared by the workflow and resolved against the live page by the Human Assistance Contract API. A stage may declare multiple controls within one verification modal, but controls outside the stage remain unavailable. Each stage needs a registered solver route. Completion moves the task run to the next contract version or out of verification.
_Avoid_: Human interaction stage, full viewer stage, unrestricted page interaction

**Verification interaction mode**:
The operation explicitly permitted for a verification target, such as click, type, or drag. The automation server rejects operations that the current target has not declared, even if the underlying browser control could technically receive them.
_Avoid_: Generic viewer capability, inferred operation

**Verification retry**:
The continuation of verification after an incomplete or incorrect result. The first version restarts the provider workflow so the next retry begins a new CAPTCHA Challenge Round rather than repeating OCR against the rejected challenge. Retries are bounded, and an exhausted or locked verification becomes an explicit task failure; provider-specific in-session refresh is deferred beyond the first version.
_Avoid_: Repeating a rejected challenge, treating an incorrect answer as an ordinary infrastructure failure

**Verification solver**:
The automated producer behind a `solver` Verification Actor, which reads a verification challenge image or audio clip and returns an answer with a Solve Confidence. The first version is a lightweight Local Verification Solver run by the automation host; a future Remote Verification Solver is plugged behind the same seam, subject to consent and de-identification. The host injects the solver answer into the live CDP session.
_Avoid_: Workflow-side solver, generic input scanner

**Local verification solver**:
The first-release client-resident Verification Solver. It preserves source-image fidelity, reads text CAPTCHAs with a bundled Pretrained CAPTCHA Recognizer as its only text engine, and reads audio CAPTCHAs with a local speech recogniser (ADR 0166). It does not ship models trained on a provider's own challenges or general-purpose heavyweight OCR such as PaddleOCR. When those methods cannot support an answer, the attempt fails or refreshes the challenge instead of expanding the client model stack.
_Avoid_: Client-side provider model, client-side fine-tuning runtime, Tesseract fallback

**Pretrained CAPTCHA recognizer**:
A neural text recognizer trained on generated CAPTCHAs, not on any provider's challenges, that the Local Verification Solver bundles as its only text CAPTCHA engine. It reads the raw image. Each CAPTCHA family's confidence threshold comes from calibration against confirmed labels.
_Avoid_: Provider model, custom model

**Remote verification solver**:
A future Verification Solver deployment boundary for provider-specific trained models, heavyweight OCR, calibrated ensembles, and centralized hard-case learning. It remains behind the Verification Solver contract and may receive a de-identified challenge image only with explicit consent.
_Avoid_: Hidden remote fallback, unconsented CAPTCHA upload

**Solve confidence**:
The probability a Verification Solver reports with its answer. It is the only acceptance evidence: a result below the challenge's confidence threshold is never submitted.
_Avoid_: Absolute certainty, human confidence

**Solve acceptance policy**:
The rule that decides whether solver evidence supports submitting one answer. An answer is submitted only when its Solve Confidence reaches the challenge's confidence threshold; otherwise nothing is submitted. When a declared OCR attempt plan reads one challenge in several ways, the structurally valid answer with the highest Solve Confidence is chosen, and equal confidence goes to the earlier declared strategy. One provider's threshold does not change another provider's (ADR 0167).
_Avoid_: Global lowered threshold, provider-name special case, implicit fallback, OCR agreement, majority guess

**Solve attempt**:
One invocation of a distinct provider-declared OCR strategy against the image belonging to one CAPTCHA Challenge Round. A round permits at most three Solve Attempts; repeating an identical strategy does not create another attempt.
_Avoid_: CAPTCHA refresh, challenge retry, repeated identical OCR strategy

**CAPTCHA challenge round**:
The CAPTCHA image or audio successfully captured by one workflow execution, the provider-declared Solve Attempts that may evaluate it, and at most one submitted answer selected by the Solve Acceptance Policy. A round is consumed only after media capture succeeds; challenge absence and failures to load, locate, or capture the challenge are ordinary workflow outcomes outside the retry budget, while captured media that violates the declared challenge contract consumes a round without submission. Campaigns apply to solver-backed `text-captcha`, `audio-captcha`, and supported `image-selection` challenges, not ordinary checkbox interaction, and use the same fixed limit of three rounds with no provider or user override. A round submits at most one answer; a provider with In-page CAPTCHA Refresh evidence may refresh an unaccepted challenge without submitting, up to five challenges within the round. A rejected submitted answer, or exhausting the round's challenges without an accepted candidate, restarts the provider workflow before capturing the next challenge; the restarted execution is the new-round boundary and does not compare media identity across rounds.
_Avoid_: OCR strategy, repeated screenshot within one workflow execution, unbounded CAPTCHA retry

**In-page CAPTCHA refresh**:
Loading a new challenge through the provider's own refresh control on the same login page, without submitting an answer or restarting the workflow, when no candidate satisfies the Solve Acceptance Policy. A provider may use it only with evidence that the refresh yields a new challenge without resetting the entered Sign-in Details; it never counts as a submitted sign-in. A source that fetches its challenge from the provider's pre-login API refreshes by requesting a new challenge from that API in the same session.
_Avoid_: Workflow restart, Solve Attempt, submitted retry

**CAPTCHA retry campaign**:
The bounded, strictly serial sequence of CAPTCHA Challenge Rounds belonging to one user-initiated provider automation operation. It appears as one running operation and one final history result even when its internal workflow execution restarts; round-level operational audit retains only timing and outcome classification, never challenge images or answers. A new round begins immediately after a valid retry outcome only when the prior workflow and browser session have finished cleanup; no separate retry delay is added unless the source declares a cooldown because its provider refuses back-to-back sign-ins. The first successfully captured challenge consumes round one, and the budget survives only the workflow restarts coordinated inside that uninterrupted operation. Success, cancellation, a non-retryable failure, three consumed rounds, application termination, or unexpected automation-process loss ends the campaign; exhausting the budget fails closed. `npm run workflow:dev` runs no campaign, so a retryable outcome ends a development run. Only a new explicit user operation starts a new campaign with a fresh budget.
_Avoid_: Independent failed history item per round, per-process retry counter, automatically renewed retry budget

**CAPTCHA campaign launch snapshot**:
The provider, collection choices, verification configuration, and Sign-in Details selected when a CAPTCHA Retry Campaign begins and reused unchanged by every internal workflow restart in that campaign. Configuration edits made while it runs apply only to a later user-initiated operation; Sign-in Details remain non-persistent execution input and neither they nor solver answers enter campaign history or audit.
_Avoid_: Per-round settings reload, persisted authentication secret, mixed-configuration campaign

**CAPTCHA retry trigger**:
The provider-verifiable reason that permits a CAPTCHA Retry Campaign to advance to another round: either the current round produced no answer satisfying the Solve Acceptance Policy, or a provider-specific rejection probe explicitly establishes that the provider rejected the submitted CAPTCHA answer. A provider without fixture or live evidence for a stable rejection signal may retry solver exhaustion but must treat an ambiguous post-submission failure as non-retryable. Incorrect sign-in details, account restrictions, transport or browser-control failures, workflow defects, and ambiguous login failures are non-retryable and end the campaign without consuming another round.
_Avoid_: Any login failure, inferred CAPTCHA rejection, generic workflow error retry

**CAPTCHA round outcome**:
The typed host-side result of routing one CAPTCHA Challenge Round: the solver accepted an answer, the solver exhausted its declared strategies, the provider verifiably rejected the submitted CAPTCHA answer, or the round ended for a non-retryable reason. A provider-rejected result requires provider-specific evidence for an exact rejection signal; an alert's mere presence is insufficient. Verification routing passes this result directly to the CAPTCHA Retry Campaign; workflows publish only their existing verification contract, while log text, exception wording, process exit status, and an unregistered workflow-to-host IPC channel never establish a CAPTCHA Retry Trigger.
_Avoid_: Retry log marker, error-message matching, inferred process failure

**Yuanta Bank login CAPTCHA**:
The single supported CAPTCHA family on the Yuanta Bank login workflow: a grid-background image whose answer is exactly six decimal digits. Automatic submission requires the Pretrained CAPTCHA Recognizer's reading at a Solve Confidence of at least 0.99. Captures with a plain background, a different geometry, or a five-digit answer are not Yuanta Bank calibration or acceptance evidence and must not influence its solver policy.
_Avoid_: Yuanta five-digit CAPTCHA, mixed-provider CAPTCHA corpus

**Yuanta Trade login audio verification**:
The single supported CAPTCHA family on the Yuanta Trade login workflow: a first-party audio clip served by the login page whose content is "開始播放" followed by exactly six spoken decimal digits rendered as Chinese numerals. The workflow switches the login to the audio verification mode, and a local speech recogniser (sherpa-onnx running the paraformer-zh-small model) transcribes the clip, mapping the Chinese numerals to decimal digits and dropping the leading prompt. A clip with a different prompt, digit count, or language is unsupported and must not be submitted automatically.
_Avoid_: Yuanta Trade image-selection solver, mixed-mode Yuanta Trade CAPTCHA corpus

**Bank SinoPac login CAPTCHA**:
The single supported CAPTCHA family on the Bank SinoPac login workflow: a 120-by-40-pixel image whose answer is exactly six decimal digits and whose glyphs are crossed by multiple colored straight interference lines. Automatic submission requires the Pretrained CAPTCHA Recognizer's reading at a Solve Confidence of at least 0.6. A capture with different dimensions, answer length, or character set is unsupported and must not be submitted automatically.
_Avoid_: Unrestricted Bank SinoPac CAPTCHA, mixed-layout Bank SinoPac CAPTCHA corpus

**Taipei Fubon login CAPTCHA**:
The supported local-solver CAPTCHA family on the Taipei Fubon Bank login workflow: a 158-by-30-pixel white-background image whose answer is exactly six decimal digits rendered as colored, variably tilted glyphs without an interference-line requirement. Automatic submission requires the Pretrained CAPTCHA Recognizer's reading at a Solve Confidence of at least 0.9. A capture with different dimensions, answer length, or character set is unsupported and must not be submitted automatically.
_Avoid_: Repeated identical Fubon OCR attempt, lowered Fubon confidence threshold, mixed-layout Fubon CAPTCHA corpus

**Hua Nan Bank login CAPTCHA**:
The single supported CAPTCHA family on the Hua Nan Bank login workflow: a 100-by-50-pixel image whose answer is exactly four decimal digits, read at its natural size rather than as a screenshot of its on-screen box. Automatic submission requires the Pretrained CAPTCHA Recognizer's reading at a Solve Confidence of at least 0.5. A capture with different dimensions, answer length, or character set is unsupported and must not be submitted automatically.
_Avoid_: On-screen Hua Nan Bank CAPTCHA screenshot, mixed-layout Hua Nan Bank CAPTCHA corpus

**Chunghwa Post login CAPTCHA**:
The single supported CAPTCHA family on the Chunghwa Post iPost login workflow: a 142-by-48-pixel image whose answer is exactly four decimal digits, read at its natural size rather than as a screenshot of its on-screen box. Automatic submission requires the Pretrained CAPTCHA Recognizer's reading at a Solve Confidence of at least 0.95. A capture with different dimensions, answer length, or character set is unsupported and must not be submitted automatically.
_Avoid_: On-screen iPost CAPTCHA screenshot, mixed-layout iPost CAPTCHA corpus

**Cathay United Bank login CAPTCHA**:
The single supported CAPTCHA family on the Cathay United Bank login form, which the statement workflow and the trusted-device registration both answer: a 70-by-22-pixel image whose answer is exactly five decimal digits, read at its natural size rather than as a screenshot of its on-screen box. Automatic submission requires the Pretrained CAPTCHA Recognizer's reading at a Solve Confidence of at least 0.8; an unaccepted challenge may be replaced by an In-page CAPTCHA Refresh. Cathay can serve the form without a CAPTCHA, and that form needs no answer. A capture with different dimensions, answer length, or character set is unsupported and must not be submitted automatically.
_Avoid_: On-screen Cathay CAPTCHA screenshot, lowered Cathay confidence threshold, mixed-layout Cathay CAPTCHA corpus

**Taishin Bank login CAPTCHA**:
The calibrated CAPTCHA family on the Taishin Bank preview source: a 120-by-36-pixel image whose answer is exactly six decimal digits. Automatic submission requires the Pretrained CAPTCHA Recognizer's reading at a Solve Confidence of at least 0.9. A capture with different dimensions, answer length, or character set is unsupported and must not be submitted automatically.
_Avoid_: Unrestricted Taishin CAPTCHA, mixed-layout Taishin CAPTCHA corpus

**Mega Bank login CAPTCHA**:
The calibrated CAPTCHA family on the Mega Bank preview source: a 100-by-49-pixel image whose answer is exactly five decimal digits. Automatic submission requires the Pretrained CAPTCHA Recognizer's reading at a Solve Confidence of at least 0.85; an unaccepted challenge may be replaced by an In-page CAPTCHA Refresh. A capture with different dimensions, answer length, or character set is unsupported and must not be submitted automatically.
_Avoid_: Unrestricted Mega CAPTCHA, lowered Mega confidence threshold, mixed-layout Mega CAPTCHA corpus

**Next Bank login CAPTCHA**:
The supported CAPTCHA family on the Next Bank preview source: the audio challenge that NextBank's CAPTCHA endpoint returns for `isAudio: true`, a list of five base64 MPEG clips, one spoken Chinese numeral each. The local speech recogniser (sherpa-onnx running the paraformer-zh-small model) transcribes each clip and maps it to one decimal digit, then joins the five digits into the answer, as the Yuanta Trade audio verification does. Acceptance is structural (every clip one digit, five digits total); correctness is left to the login outcome. The audio shape was confirmed against the live endpoint. A clip that transcribes to anything other than one digit is unsupported and must not be submitted automatically.
_Avoid_: Next Bank image OCR, a non-five-digit Next Bank audio answer

**Rakuten Bank login CAPTCHA**:
The calibrated CAPTCHA family on the Rakuten Bank preview source: a 152-by-60-pixel image whose answer is exactly four uppercase letters or decimal digits. Automatic submission requires the Pretrained CAPTCHA Recognizer's reading at a Solve Confidence of at least 0.65; an unaccepted reading or a capture outside the family's dimensions, answer length, or character set fails closed.
_Avoid_: Lowered Rakuten confidence threshold, repeated identical Rakuten OCR attempt, mixed-layout Rakuten CAPTCHA corpus

**KGI Bank login CAPTCHA**:
The calibrated CAPTCHA family on the KGI Bank preview source: a 98-by-25-pixel image whose answer is exactly six decimal digits. Automatic submission requires the Pretrained CAPTCHA Recognizer's reading at a Solve Confidence of at least 0.99. A capture outside the family's dimensions, answer length, or character set fails closed.
_Avoid_: Unrestricted KGI CAPTCHA submission, lowered KGI confidence threshold, mixed-layout KGI CAPTCHA corpus

**First Bank login CAPTCHA**:
The calibrated CAPTCHA family on the First Bank preview source: a 67-by-29-pixel image whose answer is exactly four uppercase letters or decimal digits. Automatic submission requires the Pretrained CAPTCHA Recognizer's reading at a Solve Confidence of at least 0.7. An unaccepted challenge or a capture outside the family's dimensions, answer length, or character set fails closed.
_Avoid_: Unrestricted First Bank CAPTCHA submission, lowered First Bank confidence threshold, mixed-layout First Bank CAPTCHA corpus

**Far Eastern International Bank login CAPTCHA**:
The calibrated CAPTCHA family on the Far Eastern International Bank preview source: a 100-by-30-pixel image whose answer is exactly six decimal digits. Automatic submission requires the Pretrained CAPTCHA Recognizer's reading at a Solve Confidence of at least 0.99. An unaccepted challenge or a capture outside the family's dimensions, answer length, or character set fails closed.
_Avoid_: Unrestricted FEIB CAPTCHA submission, lowered FEIB confidence threshold, mixed-layout FEIB CAPTCHA corpus

**O-Bank login CAPTCHA**:
The calibrated CAPTCHA family on the O-Bank preview source: a 152-by-60-pixel image whose answer is exactly four uppercase letters or decimal digits. Automatic submission requires the Pretrained CAPTCHA Recognizer's reading at a Solve Confidence of at least 0.99, and a capture outside the family's dimensions, answer length, or character set fails closed.
_Avoid_: Lowered O-Bank confidence threshold, unrestricted O-Bank CAPTCHA submission, mixed-layout O-Bank CAPTCHA corpus

**Verification challenge presence**:
The judgment, made at a workflow-declared verification point, of whether the challenge actually appears. When the challenge is absent the run proceeds without solving; a present challenge goes to its solver route.
_Avoid_: Assumed challenge, unconditional solve

**Human assistance contract resolution failure**:
A state in which the current semantic target or challenge region cannot be resolved against the live browser session, whether the stage is being declared or the solver route is acting on it. Nothing falls back to another element or unrestricted page interaction; the stage fails closed as a failed verification, never as a sign-in failure.
_Avoid_: Nearest-element fallback, silent target substitution

**Human assistance contract freshness**:
The requirement that every verification operation carries the current task run's contract version. The automation server rejects operations from a stale stage after navigation, modal changes, or contract updates.
_Avoid_: Stale-coordinate interaction, client-only stage tracking

**Verification input privacy**:
The boundary that keeps raw text entered into verification targets out of the human assistance contract, task logs, and analytics. CAPTCHA, OTP, password, and other authentication material is forwarded only to the live CDP session; persisted records retain target, operation, outcome, and timing metadata without reconstructing the input. A solver-produced answer is held only by the host for the live injection and is likewise never persisted or logged.
_Avoid_: Logged verification text, replayable input screenshot

**Verification screenshot privacy**:
The rule that challenge screenshots exist only in the automation host's memory for the live solve. They are cleared when the stage ends or the browser session ends, and are never persisted in task records, logs, analytics, or user-accessible exports. A local Verification Solver reads the challenge image on-device without persisting it; a remote or third-party solver may receive the challenge image only with explicit consent, de-identified from any login page, account, or personal context.
_Avoid_: Diagnostic screenshot archive, persisted challenge image

**Human assistance contract API**:
The shared host boundary through which a workflow creates or updates a human assistance contract. It owns persistence, task-run association, versioning, and fail-safe validation; provider workflows supply only their verification-specific targets, context regions, interaction modes, and completion rules. It, not the workflow, reports each stage's Automation Run Events, and it ends a stage that fails or cannot be resolved with the `human-assistance-failed` Run Event Signal; only a cancellation ends a stage without it.
_Avoid_: Raw pause log, provider-specific persistence, UI-owned contract state, workflow-emitted verification events

**Provider verification adapter**:
A provider-owned resolver and completion adapter that owns each provider's verification behaviour for a human assistance contract: it identifies the live verification controls, frames, challenge regions, allowed interaction modes, and provider-specific completion signals, captures challenge media, injects answers and confirms clicks, and performs the provider's In-page CAPTCHA Refresh when the provider declares one. The solver route resolves the adapter by contract and reaches the run's page only through it; callers cannot substitute individual steps. The page facts an adapter needs, such as selectors, frame names and calibrated image sizes, live in the provider's CAPTCHA module beside the workflow that shares them, not on the Verified source definition. The host does not infer these details from arbitrary page inputs.
_Avoid_: Generic input scanner, nearest-control heuristic
