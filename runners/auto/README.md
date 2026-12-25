# Automatic submission for Pro customers

`worker.mjs` asks SubmitFleet for the next submission of a customer who turned it on, files it in a c0mpute browser
rented for that customer alone, and reports what the directory said.

- `browser.mjs` rents and drives the browser (c0mpute's HTTP API). Nothing runs on the worker's machine.
- `page.mjs` reads a page: fields, buttons, CAPTCHA, what kind of page it is, whether the site confirmed.
- `engine.mjs` files one submission. It fills only approved facts, never pays, never solves a CAPTCHA, never resets a
  password, and reports `submitted` only with the directory's own words.
- `ai.mjs` asks a c0mpute model which fact or option belongs in a field its label did not settle. It can only pick from
  the lists it is given. What worked is saved as the directory's recipe, so the next customer needs no model.
- `mailbox.mjs` reads verification mail to `*@in.submitfleet.com`.

`node selftest.mjs` runs the engine against a practice site in a local TronBrowser. Service: `submitfleet-auto.service`.
