# Lead form: KMPL pass-through flow

Only the last call, `otp-verify`, changed. The front end now builds the complete KMPL lead
payload and sends it as `lead`. AEM encrypts it, forwards it unchanged to KMPL `lead_create`,
and returns KMPL's HTTP status and decrypted body as they came back. Captcha, OTP generate and
resend are unchanged (see `LEAD-FORM-FLOW.md`).

## The journey

```
1 captcha-generate -> 2 captcha-verify -> 3 otp-generate -> (4 resend, up to 3)
                                                |
                                      5 otp-verify  (one call, four steps inside AEM)
                                        verify OTP -> mobile guard -> encrypt + POST to KMPL -> decrypt reply
```

| Loan category in the form | `category` sent | KMPL `productType` | `portfolio` | KMPL called |
|---|---|---|---|---|
| New Car Finance | `NewCarFinance` | `NCF_CAR_FINANCE` | `CF` | yes |
| Used Car & Re-finance | `NewCarFinance` | `OCF_CAR_FINANCE` | `CF` | yes |
| Top-Up Loan (car) | `NewCarFinance` | `CAR_TOP_UP_LOAN` | `CF` | yes |
| Two-Wheeler Loan | `TWL` | `TWO_WHEELER` | `TW` | yes |
| Two-Wheeler Top-Up Loan | `TWL` | `TWO_WHEELER_TOP_UP` | `TW` | yes |
| Loan Against Property | `LAP` | `LAP` | none (left out) | yes |
| Car Lease | `CarLease` | none | - | no, form fields as before |
| Dealer Finance | `DealerFinance` | none | - | no, form fields as before |

The values come from KMPL's product table. "Top-Up Loan" alone means the car top-up; the two-wheeler one is its
own category, which must exist in the form's "Select loan category" dropdown with that name. The PV campaign
portfolio (`PV` instead of `CF` for New Car Finance and Used Car & Re-finance) is not wired yet.

## What happens on submit

1. **Form submit** (`lead-form.js`): `buildLead(form, category)` runs once and the result is
   kept in the session. For LAP, TWL and NewCarFinance it returns the KMPL payload (below).
   For CarLease and DealerFinance it returns the form's fields as before.
2. **Captcha, then OTP send** (`session.submit`): unchanged. The session keeps the latest
   `transactionId` and `token` in its closure only.
3. **Validate OTP** (`session.verifyOtp`):
   - the OTP is encrypted (RSA-OAEP SHA-256, double Base64) as before;
   - `withMobile` writes the OTP mobile into `lead.data.mobile`, so AEM's mobile guard passes
     (it compares the last 10 digits);
   - `encodeLeadPii` Base64 encodes the PII fields of `lead.data` (see below);
   - the request is POSTed to `<page>.otp-verify.json`.
4. **Reading the answer** (`post` in `lead-api.js`): look at the body, not only the status.
   - Body has **no `code` field** -> KMPL's own response (Format 1), whatever the HTTP status.
   - Body has a **`code` field** -> AEM envelope (Format 2): an error, or the success of
     CarLease and DealerFinance.

## The KMPL payload (built in `lead-payload.js`)

```json
{
  "requestId": "REQ-<timestamp>-<8 chars>",
  "source": "<per category, PRODUCT_BY_CATEGORY>",
  "productType": "<per category>",
  "data": {
    "portfolio": "<per category>",
    "consentCode": "<per category>",
    "firstName": "...", "lastName": "...", "email": "...",
    "city": "...", "pincode": "...",
    "mobile": "<the OTP number, added when sent>"
  }
}
```

- `requestId` is generated once per submission. A retry in the same session reuses it.
- Form values map through `KMPL_DATA_KEYS` (`FirstName`->`firstName`, `Location`->`city`,
  `Pincode`->`pincode`, ...). A blank field is left out.
- The fixed values (`source`, `productType`, `portfolio`, `consentCode`) live in the `kmpl`
  entry of each category in `PRODUCT_BY_CATEGORY` (`lead-api-config.js`).
- An empty value (LAP has no `portfolio`) is left out of `data`.
- Request body limit is 10 KB (`413 PAYLOAD_TOO_LARGE`).

### PII encoding (Plan 1)

Before sending, `encodeLeadPii` replaces the PII values in `lead.data` (`PII_FIELDS`: `firstName`,
`lastName`, `mobile`, `email`, `city`, `pincode`) with their Base64 (UTF-8, standard Base64).
`requestId`, `source`, `productType`, `portfolio` and `consentCode` stay readable and `lead` stays a JSON
object. The backend then AES-encrypts the lead; the browser does no AES.

```json
"lead": {"requestId":"REQ-...","source":"<source>","productType":"TWO_WHEELER",
  "data":{"portfolio":"TW","firstName":"Uko=","lastName":"VGVzdA==","mobile":"NzI4Mzg5MzYzOQ==",
          "email":"cnVwZXNoQHRlc3QuY29t","city":"TXVtYmFp","pincode":"NDAwMDAx","consentCode":"<consentCode>"}}
```

Base64 only hides the text; the protection is the backend's AES and HTTPS. The backend must decode
`mobile` before its `MOBILE_MISMATCH` check. Size (sample): 285 bytes before AES, about 420
characters after AES-GCM (12-byte IV + 16-byte tag, base64), under 1 KB for the whole request.

The alternative that was weighed (Plan 2: Base64 the whole lead into one string) is not built; it
would make `lead` a string, which the backend currently refuses.

## Handling the answer

### Format 1: KMPL response

The lead is **created** only when all three hold:

- HTTP status is 2xx
- `Status` is `SUCCESS`
- `errorFlag` is not `E`

| Result | What the code does |
|---|---|
| Created | OTP credentials wiped, `data.referenceNumber` becomes `leadId` (can be null, success step still shows), `generate_lead` analytics event, success step |
| Not created | `LeadApiError` of kind `kmpl` with `status`, `kmplCode` (KMPL `errorCode`, logged to the console) and `requestId`. The visitor sees the generic "We couldn't submit your details" message. It does not count as a wrong OTP. The OTP credentials are kept, so a retry can verify again with the same `requestId` |

### Format 2: AEM envelope

Handled by the existing error paths (`errorMessage`, `lead-form-otp.js`):

| HTTP | `code` | Meaning | Visitor sees |
|---|---|---|---|
| 413 | `PAYLOAD_TOO_LARGE` | Body over 10 KB | generic error |
| 400 | `BAD_REQUEST` | Bad JSON, missing field, `lead` not an object | server message |
| 400 | `INVALID_OTP` | Wrong or expired OTP | message with attempts left; counts as a wrong OTP |
| 429 | `OTP_ATTEMPTS_EXCEEDED` | 3 wrong attempts | resend prompt |
| 502 | `OTP_VERIFY_FAILED` | KMPL OTP verify failed | server message |
| 400 | `MOBILE_MISMATCH` | `lead.data.mobile` differs from the OTP number | server message (a bug if it appears) |
| 502 | `LEAD_FAILED` | OTP verified, but no KMPL token or no reach | server message, retry |
| 504 | `LEAD_TIMEOUT` | KMPL silent for 20 s | generic error, retry (KMPL may have created the lead, hence the same `requestId`) |
| 200 | `OK` | CarLease / DealerFinance success | success step |

## Files

| File | Role |
|---|---|
| `lead-api-config.js` | Endpoint docs, `PRODUCT_BY_CATEGORY` (`kmpl` values), `KMPL_DATA_KEYS`, `PII_FIELDS`, `KMPL_TO_CONFIRM` |
| `lead-payload.js` | `buildLead`, `buildKmplLead`, `encodeLeadPii`, `createRequestId` |
| `lead-api.js` | `withMobile`, `kmplCreated`, `post` (Format 1 vs 2), `verifyOtp` |

## Open points (confirm with KMPL)

- `source` and `consentCode` for LAP, TWL and NewCarFinance. They are empty in
  `PRODUCT_BY_CATEGORY`, the console warns about them, and KMPL will refuse the lead until they
  are set. (`productType` and `portfolio` come from KMPL's product table.)
- How a PV campaign is told, to send `portfolio: PV` instead of `CF` for New Car Finance and
  Used Car & Re-finance.
- Whether the backend decodes the Base64 PII fields before the AES step (and for the mobile
  check), or KMPL receives them still encoded; and the AES settings KMPL expects.
- Whether Car Lease (`CAR_LEASE`, `CF`) and Dealer Finance (`DEALER_FINANCE`) will be sent to KMPL.
- `requestId` format, and whether KMPL rejects duplicates by it.
- Full list of `errorCode`, `errorFlag` and `leadStatus` values, to map to friendlier messages.
- Whether a retry after `LEAD_FAILED` or `LEAD_TIMEOUT` can reuse the verified OTP.
- Whether KMPL sends its own confirmation SMS.
