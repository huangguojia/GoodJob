# 米欧客户池（customer-pool）

For the 米欧 pilot: the function pages of their original EspoCRM customer pool, rebuilt in GoodJob.
Menus and fields keep the original system's names: 客户 / 公海 / 拜访记录 / 联系人 / 报价 / 话术模板 / 加价口径.

- Frontend: the "米欧客户池" sidebar section → `frontend/src/views/33-mio-pool.html` + `frontend/src/modules/mio-pool.ts`
- Backend routes: `/api/customer-pool/*` (`backend/src/routes/customer-pool.ts`)
- Tests: `npm run test:customer-pool --workspace backend` (also part of `npm test`)

## Modules

| File | What it does |
|---|---|
| `markup.ts` | Markup rules (加价口径): match, `computeDdpQuote`, import and export of `clearance_markup_by_product` |
| `recovery.ts` | 公海 recovery: no contact within N days after claiming / no follow-up for N days / no deal after N days; extensions limited |
| `profile.ts` | Customer form fields (customer type, employee count, multiple phones and emails, landline, QQ, business-card photo …); stored in `customers.pool_profile_json` |
| `entities.ts` | Visit records, contacts, script templates (话术模板), DDP quote records |
| `repository.ts` | Document table `customer_pool_records` (memory / MySQL) |
| `espocrm.ts` | Import from the EspoCRM REST API |

## Markup rules (加价口径): how a rule is matched

Markup is added by code, never by the model. Fees are clearance (清关+关税), delivery (送仓) and ocean (海运), in USD per container.

1. Rules are tried by priority: customer > product name > customer type > carrier.
2. Within each, an exact match comes first, then "contains" (if several match, the highest amount wins). If none match, the default rule (`_default`) applies. Otherwise the markup is 0.
3. Every quote line records which rule hit and why (`match.reason`). The quote record keeps a snapshot of the rules applied, so changing a rule later does not change the explanation of an archived quote.
4. Margin = gross profit / quoted price.

The default wording template (话术模板) shows only the customer-facing numbers, never cost or margin.

## Configuring the EspoCRM import

Credentials live in server-side environment variables only; they are never exposed to the frontend:

```
ESPOCRM_BASE_URL=https://crm.example.com     # https; http is allowed on loopback only
ESPOCRM_API_KEY=...                          # EspoCRM → API User → API Key
ESPOCRM_TEAM_ID=...                          # the GoodJob team these records belong to; imports from any other team are refused
# Optional: entity names (the defaults are below)
ESPOCRM_ENTITY_ACCOUNT=Account
ESPOCRM_ENTITY_CONTACT=Contact
ESPOCRM_ENTITY_VISIT=CVisitRecord
ESPOCRM_ENTITY_MARKUP_RULE=CMarkupRule
ESPOCRM_ENTITY_SCRIPT_TEMPLATE=CScriptTemplate
ESPOCRM_PAGE_SIZE=200                         # default 200, maximum 200
```

- Requests use `GET /api/v1/{Entity}?maxSize&offset&orderBy=createdAt&order=asc` with the header `X-Api-Key`. If an entity does not exist (404), it is skipped and reported as missing.
- Imports are idempotent: records are deduplicated by `externalRef = espocrm:<Entity>:<id>`, and customers are also deduplicated by company name + country (an account with no country is imported as country 「未知」 and will not merge with a same-name customer whose country is set).
- Customers with no assigned user, or marked as 公海, go into 公海. The owner is matched by `assignedUserName`; for a name like "Mia-销售视角", the part before "-" is used.
- **The custom field names are guesses** (see `ESPO_FIELD_CANDIDATES`; each field has several candidates). Before connecting to the real system, check them against the field list under Administration → Entity Manager, and add any that are missing to the candidate list.
- Run a "dry run" import first (no writes), then the real import. Only managers and admins can import, and Agent calls are denied.

## Permissions

- Markup rules, recovery rules, importing: manager / admin.
- Approving quotes: manager / admin. Salespeople can only submit. Agents cannot approve.
- Visits / contacts / quotes follow the customer's visibility: you must have claimed the customer before you can write to it.
