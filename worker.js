const MAX_SÕITUDE_ARV = 500;
const MAX_PÄRINGU_SUURUS = 1_000_000;
const SAATMISE_PAUS_SEKUNDITES = 60;

export default {
  async fetch(päring, keskkond) {
    const url = new URL(päring.url);

    if (url.pathname === "/api/send-pdf") {
      if (päring.method !== "POST") {
        return jsonVastus({ teade: "Meetod ei ole lubatud." }, 405);
      }

      return saadaPdfEmail(päring, keskkond);
    }

    return keskkond.ASSETS.fetch(päring);
  },
};

async function saadaPdfEmail(päring, keskkond) {
  const sisendiPikkus = Number(päring.headers.get("content-length"));

  if (Number.isFinite(sisendiPikkus) && sisendiPikkus > MAX_PÄRINGU_SUURUS) {
    return jsonVastus({ teade: "PDF-i andmed on liiga mahukad." }, 413);
  }

  if (!keskkond.RESEND_API_KEY || !keskkond.RESEND_FROM_EMAIL) {
    return jsonVastus({ teade: "E-posti saatmine pole veel seadistatud." }, 503);
  }

  let andmed;

  try {
    andmed = await päring.json();
  } catch {
    return jsonVastus({ teade: "PDF-i andmed ei ole korrektsed." }, 400);
  }

  const email = turvalineTekst(andmed.email, 254).trim();

  if (!onKehtivEmail(email)) {
    return jsonVastus({ teade: "Sisesta korrektne e-posti aadress." }, 400);
  }

  if (!onLubatudSaaja(email, keskkond.ALLOWED_PDF_RECIPIENTS)) {
    return jsonVastus({ teade: "Sellele e-mailile ei saa dokumenti saata" }, 403);
  }

  if (await onSaatmisePaus(päring, email)) {
    return jsonVastus({ teade: "Palun oota enne järgmist saatmist üks minut." }, 429);
  }

  if (!onKehtivRaport(andmed.raport)) {
    return jsonVastus({ teade: "PDF-i andmed ei ole korrektsed." }, 400);
  }

  const pdfBase64 = baitideBase64(looPdf(andmed.raport));
  const failinimi = `Soidupaevik_${turvalineFailiOsa(andmed.raport.periood)}.pdf`;
  const resendVastus = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: {
      Authorization: `Bearer ${keskkond.RESEND_API_KEY}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      from: keskkond.RESEND_FROM_EMAIL,
      to: [email],
      subject: `Sõidupäevik: ${turvalineTekst(andmed.raport.periood, 100)}`,
      text: "Sõidupäeviku PDF-aruanne on lisatud manusena.",
      attachments: [{ filename: failinimi, content: pdfBase64 }],
    }),
  });

  if (!resendVastus.ok) {
    return jsonVastus({ teade: "PDF-i saatmine ebaõnnestus. Proovi uuesti." }, 502);
  }

  return jsonVastus({ teade: "PDF on e-postiga saadetud." });
}

function onKehtivRaport(raport) {
  return (
    raport &&
    typeof raport === "object" &&
    raport.üldandmed &&
    typeof raport.üldandmed === "object" &&
    Array.isArray(raport.sõidud) &&
    raport.sõidud.length <= MAX_SÕITUDE_ARV
  );
}

function onKehtivEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

function onLubatudSaaja(email, lubatudSaajad) {
  const saajad = String(lubatudSaajad || "")
    .split(",")
    .map((saaja) => saaja.trim().toLowerCase())
    .filter(Boolean);

  return saajad.includes(email.toLowerCase());
}

async function onSaatmisePaus(päring, email) {
  const ip = päring.headers.get("CF-Connecting-IP") || "tundmatu";
  const võti = new Request(`https://saatmise-piir.invalid/${encodeURIComponent(ip)}-${encodeURIComponent(email.toLowerCase())}`);
  const vahemälus = await caches.default.match(võti);

  if (vahemälus) {
    return true;
  }

  await caches.default.put(
    võti,
    new Response("1", { headers: { "Cache-Control": `max-age=${SAATMISE_PAUS_SEKUNDITES}` } }),
  );
  return false;
}

function looPdf(raport) {
  const üldandmed = raport.üldandmed;
  const read = [
    "Isikliku sõiduauto kasutamine - Sõidupäevik",
    `Periood: ${turvalineTekst(raport.periood, 100)}`,
    "",
    `Ettevõte: ${turvalineTekst(üldandmed.ettevõte, 120)}`,
    `Kasutaja: ${turvalineTekst(üldandmed.kasutaja, 120)}`,
    `Amet: ${turvalineTekst(üldandmed.amet, 120)}`,
    `Auto reg. nr.: ${turvalineTekst(üldandmed.autoRegNr, 60)}`,
    `KM. hind: ${turvalineTekst(üldandmed.kmHind, 30)} €`,
  ];

  const lisainfo = turvalineTekst(üldandmed.lisainfo, 300);

  if (lisainfo) {
    read.push(`Lisainfo: ${lisainfo}`);
  }

  read.push("", "Kuupäev | Marsruut | Eesmärk | Algusnäit | Lõppnäit | KM");

  raport.sõidud.forEach((sõit) => {
    read.push(
      [
        turvalineTekst(sõit.kuupäev, 20),
        turvalineTekst(sõit.marsruut, 90),
        turvalineTekst(sõit.eesmärk, 70),
        turvalineTekst(sõit.algNäit, 30),
        turvalineTekst(sõit.lõppNäit, 30),
        turvalineTekst(sõit.kilomeetrid, 30),
      ].join(" | "),
    );
  });

  read.push(
    "",
    `Tööpäevi: ${turvalineTekst(raport.tööpäevi, 20)}`,
    `Km kokku: ${turvalineTekst(raport.koguläbisõit, 30)}`,
    `Summa kokku: ${turvalineTekst(raport.summa, 30)} €`,
    "Hüvitise maksimummäär kuus: 335 €",
  );

  const murtudRead = read.flatMap((rida) => murraPdfRida(rida, 94));
  return looPdfBaidid(murtudRead);
}

function murraPdfRida(rida, maksimaalnePikkus) {
  if (rida.length <= maksimaalnePikkus) {
    return [rida];
  }

  const osad = [];
  let alles = rida;

  while (alles.length > maksimaalnePikkus) {
    const murdeKoht = Math.max(alles.lastIndexOf(" ", maksimaalnePikkus), 1);
    osad.push(alles.slice(0, murdeKoht));
    alles = alles.slice(murdeKoht).trimStart();
  }

  osad.push(alles);
  return osad;
}

function looPdfBaidid(read) {
  const readLehel = 52;
  const lehed = [];

  for (let indeks = 0; indeks < read.length; indeks += readLehel) {
    lehed.push(read.slice(indeks, indeks + readLehel));
  }

  if (lehed.length === 0) {
    lehed.push([""]);
  }

  const objektid = [];
  objektid[1] = "<< /Type /Catalog /Pages 2 0 R >>";
  objektid[3] = "<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>";
  const leheViited = [];
  let järgmineObjekt = 4;

  lehed.forEach((leheRead) => {
    const leheObjekt = järgmineObjekt;
    const sisuObjekt = järgmineObjekt + 1;
    järgmineObjekt += 2;
    leheViited.push(`${leheObjekt} 0 R`);

    const sisu = looLeheSisu(leheRead);
    objektid[sisuObjekt] = `<< /Length ${sisu.length} >>\nstream\n${sisu}\nendstream`;
    objektid[leheObjekt] = `<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${sisuObjekt} 0 R >>`;
  });

  objektid[2] = `<< /Type /Pages /Kids [${leheViited.join(" ")}] /Count ${lehed.length} >>`;

  let pdf = "%PDF-1.4\n%PDF\n";
  const nihked = [0];

  for (let indeks = 1; indeks < objektid.length; indeks += 1) {
    nihked[indeks] = kodeeriWinAnsi(pdf).length;
    pdf += `${indeks} 0 obj\n${objektid[indeks]}\nendobj\n`;
  }

  const xrefNihe = kodeeriWinAnsi(pdf).length;
  pdf += `xref\n0 ${objektid.length}\n0000000000 65535 f \n`;
  pdf += nihked.slice(1).map((nihe) => `${String(nihe).padStart(10, "0")} 00000 n \n`).join("");
  pdf += `trailer\n<< /Size ${objektid.length} /Root 1 0 R >>\nstartxref\n${xrefNihe}\n%%EOF`;

  return kodeeriWinAnsi(pdf);
}

function looLeheSisu(read) {
  const käsud = ["BT", "/F1 9 Tf", "36 806 Td", "14 TL"];

  read.forEach((rida) => {
    käsud.push(`(${põgenaPdfTekst(rida)}) Tj`, "T*");
  });

  käsud.push("ET");
  return käsud.join("\n");
}

function põgenaPdfTekst(tekst) {
  return tekst.replaceAll("\\", "\\\\").replaceAll("(", "\\(").replaceAll(")", "\\)");
}

function kodeeriWinAnsi(tekst) {
  const baidid = new Uint8Array(tekst.length);
  const winAnsiErandid = new Map([
    [0x20ac, 0x80],
    [0x2013, 0x96],
    [0x2014, 0x97],
    [0x2018, 0x91],
    [0x2019, 0x92],
    [0x201c, 0x93],
    [0x201d, 0x94],
  ]);

  for (let indeks = 0; indeks < tekst.length; indeks += 1) {
    const kood = tekst.charCodeAt(indeks);
    baidid[indeks] = winAnsiErandid.get(kood) ?? (kood <= 255 ? kood : 63);
  }

  return baidid;
}

function baitideBase64(baidid) {
  let binaarne = "";

  for (const bait of baidid) {
    binaarne += String.fromCharCode(bait);
  }

  return btoa(binaarne);
}

function turvalineTekst(väärtus, maksimum) {
  return typeof väärtus === "string" || typeof väärtus === "number"
    ? String(väärtus).replace(/[\r\n\t]/g, " ").slice(0, maksimum)
    : "";
}

function turvalineFailiOsa(väärtus) {
  return turvalineTekst(väärtus, 80).replace(/[^a-zA-Z0-9._-]/g, "_") || "aruanne";
}

function jsonVastus(andmed, olek = 200) {
  return new Response(JSON.stringify(andmed), {
    status: olek,
    headers: { "Content-Type": "application/json; charset=utf-8" },
  });
}
