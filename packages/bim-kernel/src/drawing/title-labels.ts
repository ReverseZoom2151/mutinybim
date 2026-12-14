// SPDX-License-Identifier: Apache-2.0
/** Built-in strip labels. Authored fields and library blocks never enter this catalog. */
const english = {
  project: "PROJECT", projectNumber: "PROJECT NO.", title: "SHEET TITLE", number: "SHEET NUMBER",
  revision: "REVISION", unissued: "NOT ISSUED", revisions: "REVISIONS", no: "NO.", description: "DESCRIPTION",
  contract_number: "CONTRACT NO.", client: "CLIENT", address: "PROJECT ADDRESS", drawn_by: "DRAWN BY",
  checked_by: "CHECKED BY", date: "DATE", status: "STATUS",
  oneHidden: "+{count} FIELD NOT SHOWN", manyHidden: "+{count} FIELDS NOT SHOWN",
};

export type TitleLabels = typeof english;

const placeholders = (s: string) => s.match(/\{count\}|[{}]/g)?.join("") ?? "";

/** Reject incomplete translations before a sheet can print a missing label or unresolved count. */
export function checkedTitleLabels(messages: Partial<TitleLabels>): TitleLabels {
  for (const key of Object.keys(english) as (keyof TitleLabels)[]) {
    const value = messages[key];
    if (!value?.trim()) throw new Error("Missing title block label " + key);
    if (placeholders(value) !== placeholders(english[key])) throw new Error("Incorrect title block placeholder in " + key);
  }
  return messages as TitleLabels;
}

const french = checkedTitleLabels({
  project: "PROJET", projectNumber: "N° DE PROJET", title: "TITRE DE LA FEUILLE", number: "N° DE FEUILLE",
  revision: "RÉVISION", unissued: "NON ÉMIS", revisions: "RÉVISIONS", no: "N°", description: "DESCRIPTION",
  contract_number: "N° DE CONTRAT", client: "CLIENT", address: "ADRESSE DU PROJET", drawn_by: "DESSINÉ PAR",
  checked_by: "VÉRIFIÉ PAR", date: "DATE", status: "STATUT",
  oneHidden: "+{count} CHAMP MASQUÉ", manyHidden: "+{count} CHAMPS MASQUÉS",
});

export function titleLabels(locale: "en" | "fr" = "en"): TitleLabels {
  return locale === "fr" ? french : english;
}
