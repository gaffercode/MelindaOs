import { describe, expect, it } from "vitest";
import type { PublicNewsContent } from "@/lib/public-news/public-news-contract";
import { addressBucket, patientDataFindings, possibleNames } from "@/lib/public-news/public-news-privacy";

// Fictional text only.
const content = (paragraph: string, extra: Partial<PublicNewsContent> = {}): PublicNewsContent => ({
  category: "kesehatan",
  title: "Kabar contoh dari rumah sakit contoh",
  summary: "Ringkasan contoh yang cukup panjang untuk memenuhi batas minimal kontrak berita publik.",
  highlights: [],
  paragraphs: ["Paragraf pembuka contoh.", paragraph],
  image: null,
  ...extra,
});

describe("possibleNames", () => {
  it.each([
    ["Ibu Contoh Pasien melahirkan bayi kembar di ruang contoh.", "Ibu Contoh Pasien"],
    ["Bapak Contoh Ayah menunggu di lobi.", "Bapak Contoh Ayah"],
    ["Terima kasih kepada Bpk. Contoh atas donasinya.", "Bpk. Contoh"],
    ["Nn. Contoh Nama menjadi relawan.", "Nn. Contoh Nama"],
    ["Sdr. Contoh hadir pagi ini.", "Sdr. Contoh"],
    ["Pasien bernama Contoh Nama dirawat tiga hari.", "Pasien bernama Contoh Nama"],
    ["Kemarin ibu Contoh Nama melahirkan bayi kembar.", "ibu Contoh Nama"],
    ["Terima kasih, bu Contoh, atas kesabarannya.", "bu Contoh"],
    ["Kami menunggu pak Contoh di lobi.", "pak Contoh"],
    ["IBU Contoh hadir.", "IBU Contoh"],
    ["Ibu Pasien Contoh Nama dirawat di ruang contoh.", "Ibu Pasien Contoh Nama"],
    ["Bapak Pasien Contoh datang pagi ini.", "Bapak Pasien Contoh"],
    ["Kisah Ibu Hamil Contoh Nama di ruang bersalin.", "Ibu Hamil Contoh Nama"],
    ["Ibu Muda Contoh memeriksakan bayinya.", "Ibu Muda Contoh"],
    ["Ibu Penderita Contoh pulang sehat.", "Ibu Penderita Contoh"],
    ["Bapak H. Contoh Nama hadir.", "Bapak H. Contoh Nama"],
    ["Ibu S. Contoh hadir.", "Ibu S. Contoh"],
    ["Ibu Hj. Contoh hadir.", "Ibu Hj. Contoh"],
    ["IBU CONTOH NAMA hadir.", "IBU CONTOH NAMA"],
    ["Bunda Contoh melahirkan.", "Bunda Contoh"],
    ["Mbak Contoh menunggu.", "Mbak Contoh"],
    ["Ibu ​Contoh hadir.", "Ibu Contoh"],
    ["Ibu Contoh hadir.", "Ibu Contoh"],
  ])("asks about %j", (paragraph, phrase) => {
    expect(possibleNames(content(paragraph))).toEqual([phrase]);
  });

  it.each([
    "Kelas Ibu Hamil dibuka setiap Sabtu.",
    "Tips Ibu Menyusui di tempat kerja.",
    "Bapak Bupati Kediri meresmikan ruang baru.",
    "Ibu Kepala Ruang memimpin apel pagi.",
    "Perawatan Ibu Pasca-Melahirkan di rumah.",
    "Kapan Ibu Boleh Pulang setelah persalinan normal?",
    "Ibu Dan Bayi sehat setelah persalinan.",
    "Pondok Pesantren An Nur mengadakan pemeriksaan.",
    "Setiap ibu Hamil berhak atas pemeriksaan.",
    "Pelayanan ibu dan anak tersedia setiap hari.",
    "Kami bertemu ibu. Mohon maaf atas keterlambatan.",
    "Laporan BPK Peraturan terbaru sudah terbit.",
    "Atur posisi ibu Trendelenburg saat prolaps tali pusat.",
    "Penatalaksanaan Bayi Lahir dari ibu Sifilis.",
    "Pemeriksaan selesai pukul 10.00 wib. Penyajian hasil besok.",
    "Bapak Ibu peserta seminar dipersilakan masuk.",
    "IBU DAN BAYI SEHAT.",
    "Tips Ibu Hamil Agar Tetap Sehat.",
    "Bapak Bupati Kediri Contoh meresmikan ruang baru.",
    "Ibu Kepala Ruang Contoh memimpin apel pagi.",
    "Skrining ibu HIV dan ibu ARV di poli contoh.",
    "Pantau ibu BAK spontan setelah persalinan.",
  ])("does not ask about ordinary text %j", (paragraph) => {
    expect(possibleNames(content(paragraph))).toEqual([]);
  });

  it("does not join a name across a line break and lists each phrase once, sorted", () => {
    expect(possibleNames(content("Bapak\nKomite datang. Sdr. Contoh dan Ibu Contoh hadir. Sdr. Contoh pulang."))).toEqual(["Ibu Contoh", "Sdr. Contoh"]);
  });
});

describe("patientDataFindings", () => {
  it("names the identifier and where it is", () => {
    expect(patientDataFindings(content("Ny. Contoh dirawat."))).toEqual(["nama pasien (Paragraf 2)"]);
    expect(patientDataFindings(content("Biasa.", { title: "Tn. Contoh pulang sehat hari ini" }))).toEqual(["nama pasien (Judul)"]);
    expect(patientDataFindings(content("Biasa.", { highlights: ["Satu.", "No RM 123456 tercatat."] }))).toEqual(["nomor RM (Sorotan 2)"]);
  });

  it("refuses a NIK written with dots or spaces", () => {
    expect(patientDataFindings(content("Nomor 0000.1111.2222.3333 tercatat."))).toEqual(["NIK (Paragraf 2)"]);
    expect(patientDataFindings(content("Nomor 0000 1111 2222 3333 tercatat."))).toEqual(["NIK (Paragraf 2)"]);
  });

  it("sees through zero-width and other format characters", () => {
    expect(patientDataFindings(content("Ny.​Contoh dirawat."))).toEqual(["nama pasien (Paragraf 2)"]);
    expect(patientDataFindings(content("Tn​. Contoh pulang."))).toEqual(["nama pasien (Paragraf 2)"]);
  });

  it("finds nothing in ordinary text", () => {
    expect(patientDataFindings(content("Kelas Ibu Hamil dibuka setiap Sabtu."))).toEqual([]);
  });
});

describe("addressBucket", () => {
  it.each([
    ["203.0.113.9", "203.0.113.9"],
    ["::ffff:203.0.113.9", "203.0.113.9"],
    ["2001:db8:1:2:3:4:5:6", "2001:db8:1:2::/64"],
    ["2001:DB8:1:2::7", "2001:db8:1:2::/64"],
    ["2001:db8::1", "2001:db8:0:0::/64"],
    ["::1", "0:0:0:0::/64"],
    ["unknown", "unknown"],
    ["bukan:alamat:valid:zz::1", "bukan:alamat:valid:zz::1"],
  ])("buckets %s as %s", (address, bucket) => {
    expect(addressBucket(address)).toBe(bucket);
  });
});
