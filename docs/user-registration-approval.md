# SMTP registration approval setup

AutomatiQA sends registration approval requests, password setup links,
rejection notices, and approved-user sign-in notifications through Nodemailer
and Gmail SMTP. There is no mock or console email fallback.

## Local development

Copy the relevant settings from `.env.example` into the server's local `.env`:

```dotenv
SMTP_HOST=smtp.gmail.com
SMTP_PORT=587
SMTP_USER=automatiqa@qaoncloud.com
SMTP_PASS=your-gmail-app-password
AUTOMATIQ_EMAIL_FROM_NAME=qaoncloudautomatiqa
AUTOMATIQ_A_ADMIN_EMAIL=sowbarnya@qaoncloud.com
USER_APPROVAL_ADMIN_EMAILS=sowbarnya@qaoncloud.com,shanmugapriya@qaoncloud.com
APP_BASE_URL=http://localhost:3000
```

For a Gmail or Google Workspace mailbox, use an app password or an SMTP relay
configuration approved by the Workspace administrator. The SMTP password must
remain server-side. Never use a `VITE_` variable or commit `.env`.

## Cloud Run staging

Create a Secret Manager secret named `SMTP_PASS`, add the Gmail app password as
its value, and grant the Cloud Run runtime service account Secret Manager
Secret Accessor on that secret. Configure the staging Cloud Run service with
`SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `AUTOMATIQ_EMAIL_FROM_NAME`,
`AUTOMATIQ_A_ADMIN_EMAIL`, `USER_APPROVAL_ADMIN_EMAILS`, and the staging
`APP_BASE_URL`. Reference the Secret Manager secret as the `SMTP_PASS`
environment variable. The staging Cloud Build config references this secret,
so create it before the next staging deployment.

## Registration and activation

The registration form accepts a full name, company email, optional company
name, and a mandatory answer to "How do you know about AutomatiQA?" (options in
`utils/registrationSource.ts`; Social Media and Others also need text). The
answer is saved on the registration request and shown to approvers on the User
Registration Approval page, the first item in their menu, and in the approval
email. The form does not request a password. The server rejects known personal and
disposable email domains, creates the Firebase Auth user disabled, and stores
the pending profile and request. An authorized admin must sign in to approve or
reject the request. The approval email's buttons open the authenticated admin
dashboard; they do not make a decision by themselves.

Approval enables the Firebase Auth account and sends a Firebase password-reset
action link for setting the first password. Firebase's one-time action code is
time-limited. The Firebase project's authorized domains must include the
configured `APP_BASE_URL` host. Rejection leaves the account disabled and
sends the optional reason to the applicant.

Any syntactically valid domain is accepted except the personal/disposable list
in `utils/userApprovalConfig.ts`. Optionally set
`APPROVED_COMPANY_EMAIL_DOMAINS=company.com,organization.in` to enforce a
specific domain allowlist. Admin decisions and registration attempts are
recorded in `user_registration_audit` and the registration/profile documents.
