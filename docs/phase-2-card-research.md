# Phase 2 card research

The first increment starts with the freight-forwarding reference company. A card uses its own investigation instructions, the company's shared instructions, and the shared card coach. The roadmap, related cards, and source documents inform the investigation. Verified figures come from the worksheet evidence.

| Layer | Purpose | Editing |
| --- | --- | --- |
| Shared card coach | Play and Chat behavior and the draft format | Console → Skills |
| Company skill | Business terminology, policies, and measurement conventions | Play & Chat, including audited super admin sessions |
| Card skill | Investigation question, metric definition, source fields, and acceptance criteria | Card editor |
| Stage investigator | Discovery across a supply-chain stage | Console → Skills, used starting in Phase 3 |

Each editor supports manual edits and AI suggestions. A suggestion stays in the editor until an authorized user saves it. Open Company and Card skills through the company's audited **Log in as** session from the super admin console.

The sample workflow supports historical worksheet metrics, evidence in Excel, persistent card chat, cancellable runs, and version-aware draft review. The server validates evidence references and controls what is sent to the model.

## Follow-on implementation

1. Add typed reads through the connector permission and masking path. Store normalized query parameters, execution time, rows returned, and query coverage with each result.
2. Add server-side aggregation and reviewed joins over stored company-scoped results. Each join definition needs an approved key, expected cardinality, and an unmatched-row policy.
3. Add retention jobs for query rows, evidence metadata, session history, and downloadable files. Test that an accepted card remains traceable after its raw rows expire.
4. Validate the sample workflow with the configured AI provider, then validate each live connector with a company account and authorized read scopes.
