// SPDX-License-Identifier: Apache-2.0
//
// Which fields are protected (#3502): credentials, identities, one-time codes, payment details and fields inside a
// container the editor marks as secret. The rule is decided from attributes and flags alone, before any value is
// read, and it fails closed: a field whose facts could not be read, or whose password flag is not a known "no",
// counts as protected. It errs on the side of protecting too much; a false positive means the person types one value
// by hand.
//
// This is the pure rule and the guard around value reads. Refusing type, paste and set-value comes with the policy
// slice; wiring it into the drivers and the canary test over every text output come after.

import type { Evidence } from "./evidence";

/** The facts read about one field before deciding. A missing attribute is `undefined` or `null`. */
export interface FieldFacts {
  /** The element's tag name, any case. */
  readonly tag?: string | null;
  readonly type?: string | null;
  readonly autocomplete?: string | null;
  readonly id?: string | null;
  readonly name?: string | null;
  readonly placeholder?: string | null;
  readonly ariaLabel?: string | null;
  readonly title?: string | null;
  /** True when an ancestor carries the editor's secret-container marker. */
  readonly insideSecretContainer?: boolean;
  /**
   * The platform's password flag (UI Automation `IsPassword` on the desktop). Leave it out where the platform has no
   * such flag. When given, only a known `false` counts as "not a password".
   */
  readonly passwordFlag?: Evidence<boolean>;
}

export type ProtectionReason =
  | "facts_unknown"
  | "hidden_or_password_input"
  | "sensitive_term"
  | "sensitive_word"
  | "credential_or_payment_autocomplete"
  | "secret_container"
  | "password_flag"
  | "password_flag_unknown";

export interface FieldProtection {
  readonly protected: boolean;
  /** Every rule that matched, in rule order. Empty only when the field is not protected. */
  readonly reasons: readonly ProtectionReason[];
}

/** The one fixed marker that stands in for a protected field's value wherever text is made. */
export const PROTECTED_VALUE = "<protected field>";

/** Matched anywhere in an attribute once spaces, dashes and underscores are removed and case is folded. */
const SENSITIVE_TERMS: readonly string[] = ["password", "passcode", "passwd", "username", "email", "phone", "mobile", "onetimecode"];
/** Matched only as a whole word, so "telescope" and "hotel" stay unprotected. */
const SENSITIVE_WORDS: ReadonlySet<string> = new Set(["otp", "2fa", "mfa", "tel"]);
/** HTML autofill tokens for credentials and payment details. */
const CREDENTIAL_OR_PAYMENT_AUTOCOMPLETE: ReadonlySet<string> = new Set([
  "username", "current-password", "new-password", "one-time-code", "webauthn",
  "cc-name", "cc-given-name", "cc-additional-name", "cc-family-name", "cc-number", "cc-exp", "cc-exp-month", "cc-exp-year",
  "cc-csc", "cc-type", "transaction-currency", "transaction-amount",
]);

const squash = (text: string): string => text.toLowerCase().replace(/[\s_-]+/g, "");

/** Splits on camelCase, digits-to-letters and any non-alphanumeric character. "otpCode" gives ["otp", "code"]. */
function words(text: string): string[] {
  return text
    .replace(/([a-z])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter(Boolean)
    .map((word) => word.toLowerCase());
}

const present = (value: string | null | undefined): value is string => typeof value === "string" && value.length > 0;

/** Decides whether a field is protected, and why. Reads no value and needs none. */
export function fieldProtection(facts: Evidence<FieldFacts>): FieldProtection {
  if (facts.state !== "known") return { protected: true, reasons: ["facts_unknown"] };
  const field = facts.value;
  const reasons: ProtectionReason[] = [];
  const type = present(field.type) ? field.type.trim().toLowerCase() : "";
  const tag = present(field.tag) ? field.tag.trim().toLowerCase() : "";

  // 1. A hidden or password input. With no tag known, the type alone decides.
  if ((tag === "" || tag === "input") && (type === "hidden" || type === "password")) reasons.push("hidden_or_password_input");

  const texts = [field.type, field.autocomplete, field.id, field.name, field.placeholder, field.ariaLabel, field.title].filter(present);
  // 2. A sensitive term, with or without spaces, dashes or underscores.
  if (texts.some((text) => SENSITIVE_TERMS.some((term) => squash(text).includes(term)))) reasons.push("sensitive_term");
  // 3a. A sensitive whole word.
  if (texts.some((text) => words(text).some((word) => SENSITIVE_WORDS.has(word)))) reasons.push("sensitive_word");
  // 3b. A credential or payment autofill token (the attribute is a space-separated token list).
  if (present(field.autocomplete) && field.autocomplete.toLowerCase().split(/\s+/).some((token) => CREDENTIAL_OR_PAYMENT_AUTOCOMPLETE.has(token))) {
    reasons.push("credential_or_payment_autocomplete");
  }
  // 4. Inside a container the editor marks as secret.
  if (field.insideSecretContainer === true) reasons.push("secret_container");
  // 5. The platform's password flag, when it has one: yes, or anything other than a known no.
  const flag = field.passwordFlag;
  if (flag !== undefined) {
    if (flag.state === "known" && flag.value === true) reasons.push("password_flag");
    else if (flag.state !== "known") reasons.push("password_flag_unknown");
  }
  return { protected: reasons.length > 0, reasons };
}

export const isProtectedField = (facts: Evidence<FieldFacts>): boolean => fieldProtection(facts).protected;

export type GuardedValue<T> =
  | { readonly state: "read"; readonly value: T }
  | { readonly state: "protected"; readonly marker: typeof PROTECTED_VALUE; readonly reasons: readonly ProtectionReason[] };

/**
 * Decide before reading: the value accessor runs only after the facts say the field is not protected. A protected
 * field gives the fixed marker and its reasons, and the accessor is never called.
 */
export function readFieldValue<T>(facts: Evidence<FieldFacts>, readValue: () => T): GuardedValue<T> {
  const decision = fieldProtection(facts);
  if (decision.protected) return { state: "protected", marker: PROTECTED_VALUE, reasons: decision.reasons };
  return { state: "read", value: readValue() };
}
