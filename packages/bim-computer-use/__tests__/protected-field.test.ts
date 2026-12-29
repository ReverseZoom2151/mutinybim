/**
 * @jest-environment node
 */
// SPDX-License-Identifier: Apache-2.0
//
// The protected-field rule (#3502): every term, every separator, the whole-word rules with their false positives,
// the autofill tokens, the secret container, the password flag, and that a protected field's value is never read.

import { absent, known, unknown } from "../src/evidence";
import { fieldProtection, isProtectedField, PROTECTED_VALUE, readFieldValue, type FieldFacts } from "../src/protected-field";

const field = (facts: FieldFacts) => known(facts);
const reasons = (facts: FieldFacts) => fieldProtection(field(facts)).reasons;
const ATTRIBUTES = ["type", "autocomplete", "id", "name", "placeholder", "ariaLabel", "title"] as const;

describe("protected fields", () => {
  it("protects hidden and password inputs, in any case, with or without a tag", () => {
    for (const type of ["password", "hidden", "PASSWORD", " Hidden "]) {
      expect(reasons({ tag: "input", type })).toContain("hidden_or_password_input");
      expect(reasons({ type })).toContain("hidden_or_password_input");
      expect(reasons({ tag: "INPUT", type })).toContain("hidden_or_password_input");
    }
    expect(reasons({ tag: "input", type: "text" })).toEqual([]);
    expect(reasons({ tag: "button", type: "hidden" })).toEqual([]);
  });

  it.each([
    "password", "Password", "PASS-WORD", "pass_word", "pass word", "newPassword", "passcode", "pass-code", "passwd",
    "username", "user name", "user-name", "user_name", "userName", "email", "e-mail", "E_Mail", "workEmail",
    "phone", "phone_number", "mobile", "mobile number", "one-time-code", "one time code", "oneTimeCode", "one_time_code",
  ])("protects the term %p in every attribute", (text) => {
    for (const attribute of ATTRIBUTES) {
      expect(isProtectedField(field({ tag: "input", [attribute]: text }))).toBe(true);
      expect(reasons({ [attribute]: text })).toContain("sensitive_term");
    }
  });

  it.each(["otp", "OTP", "otp-code", "otpCode", "enter_otp", "2fa", "2FA code", "mfa", "mfa_token", "MFA", "tel", "tel-national", "tel-local-prefix"])(
    "protects the whole word in %p",
    (text) => {
      for (const attribute of ATTRIBUTES) expect(reasons({ [attribute]: text })).toContain("sensitive_word");
    },
  );

  it.each(["telescope", "hotel", "intel", "hotp", "lotpe", "mfame", "12fab", "Storey name", "level", "wall-type", "grid label", "search", "door mark", "Note"])(
    "leaves %p unprotected",
    (text) => {
      for (const attribute of ATTRIBUTES) expect(reasons({ tag: "input", [attribute]: text })).toEqual([]);
    },
  );

  it.each([
    "username", "current-password", "new-password", "one-time-code", "webauthn", "username webauthn", "section-login current-password",
    "cc-name", "cc-given-name", "cc-additional-name", "cc-family-name", "cc-number", "billing cc-number", "cc-exp", "cc-exp-month",
    "cc-exp-year", "cc-csc", "cc-type", "transaction-currency", "transaction-amount", "CC-NUMBER",
  ])("protects the credential or payment autofill token %p", (autocomplete) => {
    expect(reasons({ tag: "input", autocomplete })).toContain("credential_or_payment_autocomplete");
  });

  it("does not treat other autofill tokens as credentials", () => {
    for (const autocomplete of ["off", "on", "organization", "address-line1", "postal-code", "country"]) {
      expect(reasons({ tag: "input", autocomplete })).toEqual([]);
    }
  });

  it("protects any field inside a secret container, whatever its attributes", () => {
    expect(reasons({ tag: "input", type: "text", name: "endpoint", insideSecretContainer: true })).toEqual(["secret_container"]);
    expect(reasons({ tag: "input", type: "text", name: "endpoint", insideSecretContainer: false })).toEqual([]);
  });

  it("treats a password flag that is not a known no as protected", () => {
    expect(reasons({ tag: "Edit", passwordFlag: known(true) })).toEqual(["password_flag"]);
    expect(reasons({ tag: "Edit", passwordFlag: unknown("IsPassword could not be read") })).toEqual(["password_flag_unknown"]);
    expect(reasons({ tag: "Edit", passwordFlag: absent() })).toEqual(["password_flag_unknown"]);
    expect(reasons({ tag: "Edit", passwordFlag: known(false) })).toEqual([]);
    expect(reasons({ tag: "Edit" })).toEqual([]);
  });

  it("fails closed when the facts themselves could not be read", () => {
    expect(fieldProtection(unknown("the attributes could not be read"))).toEqual({ protected: true, reasons: ["facts_unknown"] });
    expect(fieldProtection(absent())).toEqual({ protected: true, reasons: ["facts_unknown"] });
  });

  it("lists every rule that matched", () => {
    expect(reasons({ tag: "input", type: "password", autocomplete: "current-password", id: "otp", insideSecretContainer: true, passwordFlag: known(true) }))
      .toEqual(["hidden_or_password_input", "sensitive_term", "sensitive_word", "credential_or_payment_autocomplete", "secret_container", "password_flag"]);
  });
});

describe("reading a field's value", () => {
  it("never calls the value accessor for a protected field", () => {
    const protectedFacts = [
      field({ tag: "input", type: "password" }),
      field({ tag: "input", type: "text", autocomplete: "one-time-code" }),
      field({ tag: "input", type: "text", name: "api-key", insideSecretContainer: true }),
      field({ tag: "Edit", passwordFlag: unknown("not readable") }),
      unknown<FieldFacts>("the attributes could not be read"),
    ];
    for (const facts of protectedFacts) {
      const readValue = jest.fn(() => "canary-3502-must-not-be-read");
      const result = readFieldValue(facts, readValue);
      expect(readValue).not.toHaveBeenCalled();
      expect(result).toMatchObject({ state: "protected", marker: PROTECTED_VALUE });
      expect(JSON.stringify(result)).not.toContain("canary-3502");
    }
  });

  it("reads the value of a field that is not protected, once", () => {
    const readValue = jest.fn(() => "Level 2");
    expect(readFieldValue(field({ tag: "input", type: "text", name: "storey" }), readValue)).toEqual({ state: "read", value: "Level 2" });
    expect(readValue).toHaveBeenCalledTimes(1);
  });

  it("uses one fixed marker", () => {
    expect(PROTECTED_VALUE).toBe("<protected field>");
  });
});
