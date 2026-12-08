// The form that adds an account.
//
// Only the router's own page has it. A key is typed there and nowhere else:
// never in the window a site opens, and never in a frame. The account is saved
// in this browser, in the router's own storage, with the key encrypted.

import { PROVIDERS } from "/providers.js";
import { saveAccount, random } from "/store.js";

const esc = (text) => String(text).replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);

const FIELDS = `
  <div><label for="provider">Provider</label><select id="provider" name="provider" aria-describedby="provider-note"></select><p class="small muted" id="provider-note"></p></div>
  <div><label for="label">Name for this account</label><input type="text" id="label" name="label" required maxlength="40" placeholder="Work key"></div>
  <div id="key-row"><label for="key">API key</label><input type="password" id="key" name="key" autocomplete="off" spellcheck="false" autocapitalize="none"><label class="inline-check" for="show-key"><input type="checkbox" id="show-key"> Show API key</label></div>
  <div><label for="models">Models, separated by commas</label><input type="text" id="models" name="models" required spellcheck="false" autocapitalize="none" enterkeyhint="done"></div>
  <div class="actions"><button type="submit" class="accent">Save</button><span class="small muted" id="form-state" role="status" aria-live="polite"></span></div>`;

// Fill an empty <form> with the fields and make it work.
// onSaved(account) is called after an account is saved.
export function accountForm(form, onSaved) {
  form.innerHTML = FIELDS;
  const field = (id) => form.querySelector("#" + id);
  const keyed = Object.entries(PROVIDERS).filter(([, p]) => p.needsKey || p.local);
  field("provider").innerHTML = keyed.map(([id, p]) => `<option value="${esc(id)}">${esc(p.name)}</option>`).join("");
  const clearInvalid = () => { for (const id of ["label", "key", "models"]) field(id).removeAttribute("aria-invalid"); };
  const say = (text, isError = false) => {
    const el = field("form-state");
    el.textContent = text;
    el.className = isError ? "small error" : "small muted";
  };
  const providerChanged = () => {
    const p = PROVIDERS[field("provider").value];
    field("provider-note").textContent = p.note;
    field("key-row").hidden = !p.needsKey;
    field("key").required = !!p.needsKey;
    field("show-key").checked = false;
    field("key").type = "password";
    field("models").value = p.models.join(", ");
    clearInvalid();
    say("");
  };
  field("show-key").addEventListener("change", () => {
    field("key").type = field("show-key").checked ? "text" : "password";
  });
  for (const id of ["label", "key", "models"]) {
    field(id).addEventListener("input", () => field(id).removeAttribute("aria-invalid"));
  }
  field("provider").onchange = providerChanged;
  providerChanged();

  form.onsubmit = async (event) => {
    event.preventDefault();
    clearInvalid();
    const provider = field("provider").value;
    const p = PROVIDERS[provider];
    const label = field("label").value.trim();
    const key = p.needsKey ? field("key").value.trim() : "";
    const models = field("models").value.split(",").map((m) => m.trim()).filter(Boolean);
    const fail = (id, message) => {
      say(message, true);
      field(id).setAttribute("aria-invalid", "true");
      field(id).focus();
    };
    if (!label) return fail("label", "Enter a name for this account.");
    if (p.needsKey && !key) return fail("key", "Enter an API key for " + p.name + ".");
    if (!models.length) return fail("models", "Enter at least one model name.");
    // The key is encrypted as it is saved. From here on it is not kept anywhere as text.
    const account = { id: random(6), provider, label, models };
    try { await saveAccount(account, key); }
    catch (error) { say("That could not be saved: " + (error.message || error), true); return; }
    form.reset();
    providerChanged();
    say("Account saved.");
    onSaved?.(account);
  };
}
