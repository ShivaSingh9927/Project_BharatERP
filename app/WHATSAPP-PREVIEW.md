# WhatsApp integration — local preview

This module uses Meta's official WhatsApp Business Platform Cloud API. It provides inbound text and attachment metadata, deduplicated storage, a company-scoped inbox, and operator-initiated text replies in an open customer service window. It does not process invoice files, post vouchers, send reminders, send approved templates, track delivery receipts or run AI tools yet.

## Explore without Meta credentials

For a standalone UI demo, run `npm install` (once) then `npm run whatsapp:demo` from `app`. No database, Docker, migrations, or credentials are required. Open http://127.0.0.1:4321/whatsapp and keep the terminal running; stop with Ctrl+C. If port 4321 is occupied, set WHATSAPP_DEMO_PORT to an unused port. Other ERP pages are not served by the standalone demo. If using Node.js 22.18+ or 24+, directly run `node --experimental-strip-types src/web/whatsappDemo.ts` without installing dependencies. For the integrated workspace, run the seeded local ERP with npm run web, then open http://127.0.0.1:4321/whatsapp. The WhatsApp navigation is visible to the supported local roles by default, unless WHATSAPP_LOCAL_PREVIEW=0. Incomplete or mismatched configuration opens a clearly labeled synthetic demo inbox. Demo replies only modify the current page, cannot call the live send route, and are never saved. Connection setup displays presence of environment variable groups, not credentials or provider verification. When valid company-scoped configuration is present the live inbox is the default, with a separate demo toggle. Use the search, Needs reply and Documents filters to explore messages and metadata. The preview includes no AI processing or file download.

## Setup

1. Back up your development database, check out the whatsapp branch and run npm install and npm run migrate from app.
2. In Meta for Developers, create/configure the WhatsApp product and use a test number. Obtain the WhatsApp Business Account ID, business phone number ID, supported Graph version, app secret, and access token with messaging access. Create your own random webhook verification token.
3. Copy the WhatsApp entries in .env.example into your local .env (never commit real credentials). Set the firm and client UUIDs using your seeded local database, and list opted-in test recipients as comma-separated international digits without a plus. The module currently supports one configured business number/client mapping. Set WHATSAPP_LOCAL_PREVIEW=1.
4. Run npm run whatsapp:webhook and npm run web in separate terminals. Forward only /webhooks/whatsapp on a dedicated HTTPS reverse proxy to localhost:4322; do not expose localhost:4321 or use the unauthenticated review server publicly. Subscribe to the messages field on Meta.
5. Send a test WhatsApp message from an allowlisted sender. In http://127.0.0.1:4321/whatsapp, refresh the inbox. The CA/owner can manually reply within 24 hours of an inbound message. Meta API acceptance does not mean delivered.
6. Run npm test -- whatsapp.test.ts and npm run typecheck. To disable, stop the webhook and unset WHATSAPP_LOCAL_PREVIEW. Keep records and the migration for audit.

## Security and limitations

The dedicated ingress verifies the exact body with the app secret, checks the WABA and phone IDs, rejects unknown senders, limits payload size, and persists idempotently through the existing firm-scoped application role. The inbox additionally validates the ERP user and company. Replies are manually initiated; there are no automatic retries on ambiguous provider failures. The operator must check Meta before retrying.

Production requires authenticated ERP sessions, verified per-client WhatsApp onboarding and consent, a durable media download and malware scanning pipeline, OCR review, template approvals, delivery status tracking, retention/deletion rules, rate limits, encrypted secrets and operational monitoring. The development review server is not suitable for deployment.

Reference: https://developers.facebook.com/documentation/business-messaging/whatsapp/overview
