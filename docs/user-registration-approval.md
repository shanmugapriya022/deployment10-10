# Registration approval email setup

AutomatiQA sends approval requests, approval confirmations, rejection notices,
and admin sign-in notifications through Resend. Email delivery has no console or
mock fallback. Configure these server-side before accepting registrations:

```dotenv
AUTOMATIQ_EMAIL_PROVIDER=resend
AUTOMATIQ_EMAIL_FROM_NAME=qaoncloudautomatiqa
AUTOMATIQ_EMAIL_FROM_ADDRESS=verified-sender@your-domain.example
RESEND_API_KEY=server-side-secret
AUTOMATIQ_PUBLIC_URL=https://your-automatiqa-url
USER_APPROVAL_ADMIN_EMAILS=sowbarnya@qaoncloud.com,shanmugapriya@qaoncloud.com
```

Verify the sender domain with Resend first. Keep the API key in server runtime
secrets, never in a `VITE_` variable or client bundle. If email delivery is
not configured, registration returns a service-unavailable response rather
than pretending that a message was delivered.

By default, any syntactically valid email domain is accepted except the
consumer and disposable providers listed in `utils/userApprovalConfig.ts`.
To enforce a company-specific allowlist, set
`APPROVED_COMPANY_EMAIL_DOMAINS=company.com,organization.in` on the server.

Approval links in admin emails open the approval dashboard and preselect the
request. They do not mutate account state directly. The approver must sign in
with an address in `USER_APPROVAL_ADMIN_EMAILS`; the backend revalidates that
identity and atomically claims each pending request before applying a decision.
Decisions are recorded in `user_registration_audit` and on the request/profile.
