# Service Request form: Verify and Submit flow

The form calls two AEM pass-through servlets. For each one, the front end does three things:

- It builds the complete upstream request: NB014 XML for Verify, KMPL SR JSON for Submit.
- It encrypts and encodes that request, and sends it as `{ "payload": "..." }`.
- It reads the upstream status and body as they come back.

AEM itself adds, checks and rewrites no field. The captcha APIs are the lead form's. Settings
are in `service-request-api-config.js` and the requests in `service-request-api.js`.

```
Verify:  product + loan account no. -> NB014 XML -> encrypt -> POST <page>.sr-verify.json
         -> NB014 status + XML -> party_id fills Party ID
Submit:  captcha-verify (pass cookie, 5 min) -> KMPL SR JSON -> encrypt -> POST <page>.sr-submit.json
         -> KMPL status + JSON -> data.CaseNumber -> Thank You popup
Login-popup subjects: captcha-verify only, no Submit API call -> Complete Your Request popup
```

## Encryption (FE) and decryption (BE)

| Step | Who | What |
|---|---|---|
| 1 | FE | The request text's UTF-8 bytes are cut into pieces of at most 190 bytes |
| 2 | FE | Each piece is RSA-OAEP encrypted (SHA-256 digest and MGF1, no label) with the SR public key, giving 256 bytes each. The pieces are joined in order |
| 3 | FE | The joined bytes are encoded in Base64URL (`-` `_`, no `=`), once. The body is `{"payload":"<that>"}` |
| 4 | BE | Base64URL decode |
| 5 | BE | **Every 256 bytes is one block**: decrypt each block in order and join the plain bytes, then read them as UTF-8 |
| 6 | BE | AES-encrypt and call NB014 or KMPL |

A 2048-bit RSA-OAEP SHA-256 block holds at most 190 bytes, which is why the payload is cut into
pieces:

| Request | Typical size | Blocks |
|---|---|---|
| Verify XML | 209 bytes | 2 |
| Submit JSON (with a 200-character message) | about 465 bytes | 3 |

A text of 190 bytes or less is one block, which is exactly the guide's single-block format. **The
BE must decrypt in 256-byte blocks (step 5).** Today it decrypts one block only.

The keys are `SR_PUBLIC_KEYS`: one public key per environment, picked by host name
(`SR_KEY_HOSTS`). They are not the OTP keys. If a host has no key, the request is not sent: the
form shows its error and the console warns.

## Verify (`sr-verify`)

```xml
<?xml version="1.0"?><request_xml><sourceappcode>KMPSF</sourceappcode><RqUID>612662613</RqUID><message_type_cd>NB014</message_type_cd><appl>CF</appl><apac>123456789012</apac><mdn>8983976663</mdn></request_xml>
```

| Field | Source |
|---|---|
| `sourceappcode`, `message_type_cd` | Fixed: `NB014_FIXED` |
| `RqUID` | `createRqUid()`: 9 digits from the time |
| `appl` | "Select product": the sheet's Product value, e.g. `CF` |
| `apac` | "Loan account number" |
| `mdn` | `MDN`, temporarily `8983976663` (TODO) |

| Answer | Result |
|---|---|
| 2xx with `<party_id>` | Verified: Party ID is filled and the check mark replaces Verify |
| 2xx without `party_id`, or any NB014 error status with a body | "Enter valid APAC number" (the field's invalid message) |
| Empty body: bare 400, 500, 502 or 504 from AEM; timeout; network; no key | "We couldn't verify the loan account number right now…" (or the timeout / network text) |

`cust_name` is read but not shown.

## Submit (`sr-submit`)

```json
{"requestId":"SR-1798612662614-KMQ8BN","source":"SR","partyId":"36232316","loanNo":"123456789012",
 "subject":"Refund of payment","subType":"Refund to be done","city":"Mumbai",
 "message":"<description> Subject:<subject> SubSubject:<sub-type>"}
```

The case is created when all of these hold: HTTP 2xx, `status` is `SUCCESS`, `errorFlag` is not
`E`, and `data.CaseNumber` is present. The Thank You popup then shows, and `{caseNumber}` in its
authored text becomes the case number.

| Answer | Result |
|---|---|
| Created | Thank You popup. The captcha pass is used up |
| Bare 403 (no captcha pass) | A new captcha is loaded, with "Please enter Captcha" |
| KMPL non-2xx with a body | The generic error. The pass is kept (AEM gives it back), so Submit can be retried |
| 2xx but not `SUCCESS` | The generic error. The pass is used up, so a new captcha is needed |
| Bare 400, 500, 502 or 504; timeout; network | The generic error, or the timeout / network text |

`errorCode` is logged to the console. No PII is ever logged: no payload, party ID or account
number.

## Form rules (client validation sheet)

| Field | Rule | Empty | Invalid |
|---|---|---|---|
| Party ID | Disabled. Filled by Verify only | Please enter Party Id | — |
| Select product | Dropdown | Please select the Product | — |
| Loan account number | Digits only by default. Length 12–15 (`LOAN_ACCOUNT_LENGTH` or the field's Options, e.g. `12-15`). Verify is enabled within the length | Please enter apac number | Enter valid APAC number |
| Select subject / sub-subject / city | Dropdowns | Please select subject / sub-subject / city | — |
| Enter your message | Free text, at most 200 characters | Please enter message | Message length cannot be more than 200 characters |
| Captcha | As shown | Please enter Captcha | Invalid Captcha |

An authored "Message when empty" or "Message when invalid" wins over these.

Changing the number or the product clears the verification and the Party ID.

## Authoring

- **Field type** of the loan account number:
  - "Loan account number - digits only (with Verify)"
  - "Loan account number - letters and numbers (with Verify)"
- **No-API subjects** come from "Subjects that open the Login popup". The format is
  `Subject` (all its sub-subjects) or `Subject > Sub-subject`, comma separated. When it is
  empty, the list in `SELF_SERVICE_SUBJECTS` is used.
- **Thank You popup:** icon (`successImage`), heading and text, optional button.
- **Complete Your Request popup:** icon (`loginImage`), heading and text, Login button.

## Open points

1. **BE:** decrypt in 256-byte blocks (step 5 above).
2. **BE:** the SR public key for each environment, and the dev host name.
3. **Client:** the loan account length (12–15 for now).
4. **Client / business:** whether `mdn` is needed and where it comes from (temporarily
   `8983976663`).
5. **Kotak (NB014):**
   - The `RqUID` format.
   - The full list of `appl` codes.
   - The error body when an account is not found.
6. **KMPL:**
   - The `requestId` format.
   - The `message` format and its maximum length.
   - A sample error body, the values of `status`, and the meaning of `errorFlag`.
