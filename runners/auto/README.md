# Automatic submission for Pro customers

`worker.mjs` asks SubmitFleet for the next submission of a customer who turned it on, files it in a c0mpute browser
rented for that customer alone, and reports what the directory said.

- `browser.mjs` rents and drives the browser (c0mpute's HTTP API). Nothing runs on the worker's machine.
- `page.mjs` reads a page: fields, buttons, CAPTCHA, what kind of page it is, whether the site confirmed.
- `engine.mjs` files one submission. It fills only approved facts, never pays, resets a password only on an account
  it made itself, and reports `submitted` only on the directory's own word: what its page says, what its server
  answered to the form, or that it already has the product.
- `ai.mjs` asks a c0mpute model which fact or option belongs in a field its label did not settle. It can only pick from
  the lists it is given. What worked is saved as the directory's recipe, so the next customer needs no model.
- `mailbox.mjs` reads verification mail to `*@in.submitfleet.com`.

`node selftest.mjs` runs the engine against a practice site in a local TronBrowser. Service: `submitfleet-auto.service`.

## Accounts, pictures and second tries

- One password per customer address and directory, worked out from `SF_ACCOUNT_SECRET` each time; nothing is stored.
  Keep that secret when other keys are rotated: with a new one every account goes through "forgot password" once.
- The logo comes from the product (or its page's icon); the screenshot is taken in the rented browser.
- `ENGINE` in `worker.mjs`: raise it when the engine learns something. What an older one stopped at before sending
  anything (`needs_human`) is then handed out once more. Forms that may have arrived never are.

## Engine 5: what is no longer left to a person

- **Sign-in buttons.** A page of Google and GitHub buttons is only a stop when it offers no address and password or
  mailed link behind them. Directories that truly take nothing else stay closed: we hold no Google or GitHub account
  for customers.
- **CAPTCHAs.** With `SF_CAPTCHA_KEY` (a c0mpute key) reCAPTCHA v2, hCaptcha and Turnstile on a form are solved by
  c0mpute's `captcha-buster` and the answer is handed to the form. Three solves a run at most; without the key, or when
  the site still refuses, the run ends as before. A site that blocks the browser outright is never worked around.
- **No form found.** Before giving up, the usual places are looked at once (`/submit`, `/add`, `/submit-tool`, ...).
- **Silence.** A form whose page says nothing counts only when the site's own server took the request that carried
  it and the form is plainly done with: the same form emptied again, or another page with nothing left to fill in.
  A next step, a preview or a saved draft is none of that (engine 5 counted one; migration 15 took it back).
  "Already submitted" counts too: the earlier try arrived.
- **Not sent.** When the page asked its server for nothing after the button was pressed, the form never left it. That
  is `needs_human` with what the page said, and a later engine may try again; it is not "sent, unconfirmed".
- **What forms ask besides the profile (engine 6).** A small sum instead of a CAPTCHA, a contact name where the
  customer gave no person's, and boxes that are a choice (Web among platforms, the pricing model).
- **Second looks.** A run that stopped or broke before sending is handed out again to a newer engine. A form that was
  sent and never confirmed gets one more try from engine 5 on, never a third.
- **Several browsers.** Our own (admin) workspace is worked by up to `SUBMITFLEET_AUTO_LANES` browsers at once, never
  two on one directory. Customers keep one. `SF_WORKERS` is how many the worker runs (c0mpute allows three rentals).
- **Evidence.** What a run that was not confirmed was looking at goes to `~/submitfleet-runner/auto-evidence.jsonl`
  (page words, fields, buttons, the site's answers). Write the next engine from that file, not from guesses.

## Handing the browser to the owner

What only a person can finish (a CAPTCHA, a Google sign-in) is "Your turn" in its campaign. When the owner presses
"Finish in a c0mpute browser", the next free lane takes that submission before the line (`handoff: true` in the job),
fills in what it can, and posts the rental's control link to `/worker/v1/runs/:id/handoff`. It then waits, up to 25
minutes, until the owner marks the submission or closes the browser, and stops the rental, which ends the link.
