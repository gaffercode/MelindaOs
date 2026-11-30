import { findPatientIdentifiers, identifierLabels, type PatientIdentifier } from "../phi-guard";
import type { PublicNewsContent } from "./public-news-contract";

/**
 * The text as a reader sees it: compatibility forms folded (NFKC), invisible format characters
 * such as a zero-width space removed, and every kind of space made a plain space. Both checks
 * read this form, so "Ny.​Contoh" is caught like "Ny. Contoh".
 */
const visible = (text: string) => text.normalize("NFKC").replace(/\p{Cf}/gu, "").replace(/\p{Zs}/gu, " ");

/** Each text of an item, in its visible form, with the name staff see for it in the form. */
function fieldsOf(content: PublicNewsContent): [string, string][] {
  const fields: [string, string][] = [
    ["Judul", content.title],
    ["Ringkasan", content.summary],
    ...content.highlights.map((text, index): [string, string] => [`Sorotan ${index + 1}`, text]),
    ...content.paragraphs.map((text, index): [string, string] => [`Paragraf ${index + 1}`, text]),
  ];
  return fields.map(([field, text]) => [field, visible(text)]);
}

// The shared guard accepts a space or a hyphen between the four groups of a NIK; public news also refuses dots.
const DOTTED_NIK = /(?<!\d)\d{4}\.\d{4}\.\d{4}\.\d{4}(?!\d)/;

/**
 * Patient identifiers that are never allowed in public news, each with the field it is in,
 * e.g. "nama pasien (Paragraf 2)". No confirmation can pass these.
 */
export function patientDataFindings(content: PublicNewsContent): string[] {
  return fieldsOf(content).flatMap(([field, text]) => {
    const found = new Set<PatientIdentifier>(findPatientIdentifiers(text));
    if (DOTTED_NIK.test(text)) found.add("nik");
    return [...found].map((name) => `${identifierLabels[name]} (${field})`);
  });
}

// A full honorific in any case ("ibu", "IBU") and never with a full stop, which would end a sentence;
// an abbreviation only as written ("Bpk", not "BPK"), with or without its full stop. Up to four
// name-like words follow: a capitalised word, an initial or short title with a full stop ("H.",
// "Hj."), or a word in capitals ("CONTOH").
const anyCase = (word: string) => [...word].map((letter) => `[${letter.toUpperCase()}${letter.toLowerCase()}]`).join("");
const HONORIFIC_WORD = ["Ibu", "Bu", "Bapak", "Pak", "Bunda", "Mbak", "Mas", "Nyonya", "Tuan", "Nona", "Saudara", "Saudari"].map(anyCase).join("|");
const HONORIFIC_SHORT = "Bpk|Nn|Sdri|Sdr";
const NAME_WORD = "(?:[A-Z][a-z]{0,2}\\.|[A-Z][a-z'’]+|[A-Z]{2,})(?![A-Za-z])";
const NAME_AFTER_HONORIFIC = new RegExp(`\\b(?:(?:${HONORIFIC_WORD})|(?:${HONORIFIC_SHORT})\\.?)((?:[ \\t]+${NAME_WORD}){1,4})`, "g");
const NAMED_PATIENT = /\bpasien[ \t]+(?:bernama|atas[ \t]+nama|a\.[ \t]?n\.?)[ \t]+\S+(?:[ \t]+\S+)?/gi;
// An office: the words after it name a public role or its holder, not a patient ("Bapak Bupati Kediri").
const OFFICE = new Set(
  ("Kader Guru Bidan Perawat Dokter Dr Direktur Wakil Kepala Ketua Pimpinan Manajer Koordinator Pejabat Pengurus " +
    "Bupati Wali Walikota Gubernur Menteri Presiden Camat Lurah Kades Kapolres Dandim").split(" "),
);
// A role, a condition, another honorific or a title-case word that is not a name; skipped before the name.
const NOT_A_NAME = new Set(
  ("Hamil Menyusui Nifas Melahirkan Bersalin Pasca Baru Muda Balita Bayi Anak Rumah Tangga Kandung Boleh Pulang Hepatitis Sifilis Trendelenburg " +
    "Penderita Peserta Pasien Penerima Kota Negara Pertiwi Hebat Sehat Agar Tetap Bisa Dapat Tidak " +
    "Ibu Bu Bapak Pak Bunda " +
    "Dan Yang Di Ke Dari Untuk Dengan Saat Setelah Sebelum Sedang Akan Harus Perlu Wajib Juga").split(" "),
);
const asTitle = (word: string) => word.charAt(0) + word.slice(1).replace(/\.$/, "").toLowerCase();

/**
 * Phrases that may name a person ("Ibu Contoh", "Ibu Hamil Contoh", "pasien bernama Contoh").
 * Leading role words are skipped, so a name after them is still found; an office word drops the
 * phrase. Staff must confirm each phrase before the text is stored or published. Sorted, each once.
 */
export function possibleNames(content: PublicNewsContent): string[] {
  const phrases = new Set<string>();
  for (const [, text] of fieldsOf(content)) {
    for (const match of text.matchAll(NAME_AFTER_HONORIFIC)) {
      const raw = match[1].trim().split(/[ \t]+/);
      const honorific = match[0].slice(0, match[0].length - match[1].length);
      // A word in capitals is a name only in a line written in capitals ("IBU CONTOH"); after "ibu" it is an acronym ("ibu HIV").
      const capsLine = honorific === honorific.toUpperCase();
      const words = raw.map(asTitle);
      if (OFFICE.has(words[0])) continue;
      const isName = (word: string, index: number) => !NOT_A_NAME.has(word) && (capsLine || !/^[A-Z]{2,}$/.test(raw[index]));
      if (words.some(isName)) phrases.add(match[0]);
    }
    for (const match of text.matchAll(NAMED_PATIENT)) phrases.add(match[0]);
  }
  return [...phrases].sort();
}

const HEXTET = /^[0-9a-f]{1,4}$/i;
const IPV4_MAPPED = /^::ffff:(\d{1,3}(?:\.\d{1,3}){3})$/i;

/** The four leading groups of an IPv6 address, or null when it is not one. */
function ipv6Prefix(address: string): string[] | null {
  const halves = address.split("::");
  if (halves.length > 2) return null;
  const head = halves[0] ? halves[0].split(":") : [];
  const tail = halves.length === 2 && halves[1] ? halves[1].split(":") : [];
  const missing = 8 - head.length - tail.length;
  if (halves.length === 1 ? missing !== 0 : missing < 1) return null;
  const groups = [...head, ...Array<string>(halves.length === 2 ? missing : 0).fill("0"), ...tail];
  if (!groups.every((group) => HEXTET.test(group))) return null;
  return groups.slice(0, 4).map((group) => Number.parseInt(group, 16).toString(16));
}

/**
 * The rate-limit bucket for an address: an IPv4 address as is (also when mapped into IPv6), and an
 * IPv6 address by its /64, since one subscriber usually holds a whole /64. Anything else is unchanged.
 */
export function addressBucket(address: string): string {
  const mapped = IPV4_MAPPED.exec(address);
  if (mapped) return mapped[1];
  if (!address.includes(":")) return address;
  const prefix = ipv6Prefix(address);
  return prefix ? `${prefix.join(":")}::/64` : address;
}
