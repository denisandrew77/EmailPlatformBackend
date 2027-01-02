const escapeHtml = (value) => {
  return String(value ?? "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#039;");
};

const formatDate = (dateValue) => {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateValue);
  return match ? `${match[3]}.${match[2]}.${match[1].slice(-2)}` : "";
};

const formatLocation = (location = {}) => {
  const country = escapeHtml(location.country);
  const postalCode = escapeHtml(location.postalCode);
  const city = escapeHtml(location.city);
  const date = escapeHtml(formatDate(location.date));
  const time = escapeHtml(location.time);

  return `${country}-${postalCode} - ${city} - ${date} - ${time}`;
};

const buildSubject = (data) => {
  const loadingCountry = data.loading?.country ?? "";
  const loadingPostalCode = data.loading?.postalCode ?? "";
  const deliveryCountry = data.delivery?.country ?? "";
  const deliveryPostalCode = data.delivery?.postalCode ?? "";

  return `Transport from ${loadingCountry} ${loadingPostalCode} to ${deliveryCountry} ${deliveryPostalCode}`;
};

const formatGoodTextLine = (good = {}) => {
  const stackText = good.stack ? "yes" : "no";

  return `${Number(good.number || 0)} ${good.type || "Goods"} - ${good.length || 0} x ${good.width || 0} x ${good.height || 0} (LxWxH) - ${Number(good.weight || 0)} kgs - stack - ${stackText}`;
};

const formatGoodsTextLines = (goods = []) => {
  return goods.length ? goods.map(formatGoodTextLine) : ["No goods registered"];
};

const formatGoodHtmlLine = (good = {}) => {
  return escapeHtml(formatGoodTextLine(good));
};

const formatGoodsHtml = (goods = []) => {
  if (!goods.length) {
    return `<div style="font-size:15px; line-height:1.6;">No goods registered</div>`;
  }

  return goods
    .map((good, index) => `<div style="font-size:15px; line-height:1.6; ${index === 0 ? "" : "margin-top:8px;"}">${formatGoodHtmlLine(good)}</div>`)
    .join("");
};

const getObservations = (data) => {
  return String(data.observations ?? data.observation ?? data.remarks ?? "").trim();
};

const getOfferUrl = (data) => {
  if (!data.offerUrl) return "";
  const url = new URL(data.offerUrl);
  const expected = new URL(process.env.OFFER_FORM_URL || "https://quote.byexpressautomation.com");
  if (url.protocol !== "https:" || url.origin !== expected.origin || url.username || url.password
    || !/^[A-Za-z0-9_-]{32}$/.test(url.hash.slice(1))) throw new Error("Invalid private quotation link");
  return url.toString();
};

const buildText = (data, view = {}) => {
  const offerUrl = getOfferUrl(data);
  const observations = getObservations(data);
  const lines = [
    "Hello,",
    "",
    view.introText ?? "Can i have your best price and service option for:",
    "",
    `Load Order: ${data.loadOrder}`,
    "",
    `Loading: ${formatLocation(data.loading)}`,
    "",
    `Delivery: ${formatLocation(data.delivery)}`,
    "",
    "Goods:",
    ...formatGoodsTextLines(data.goods),
  ];

  if (observations) {
    lines.push("", "Observations:", observations);
  }
  if (offerUrl) lines.push("", `Make an offer: ${offerUrl}`);

  const textLines = [
    ...lines,
    "",
    view.closingText ?? "Thank you for your answer.",
    "",
    "Best regards,",
    "ByExpress Spain & France",
  ];

  if (data.unsubscribeUrl) {
    textLines.push(
      "",
      `If you do not want to receive our transport offers any more, please click here: ${data.unsubscribeUrl}`,
    );
  }

  return textLines.join("\n");
};

export const buildQuotationEmail = (data, view = {}) => {
  const logoUrl = process.env.BYEXPRESS_LOGO_URL;
  const offerUrl = getOfferUrl(data);
  const subject = view.subject ?? data.subject ?? buildSubject(data);
  const text = buildText(data, view);
  const observations = getObservations(data);

  const html = `
<!doctype html>
<html>
  <head>
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <style>
      .offer-cta { transition:background-color .15s ease, box-shadow .15s ease, transform .15s ease; }
      .offer-cta:hover { background-color:#adddff !important; color:#0b2a5b !important; box-shadow:0 3px 8px #0b2a5b24; }
      .offer-cta:focus { outline:2px solid #3475a7; outline-offset:3px; }
      .offer-cta:active { background-color:#90ccf3 !important; box-shadow:inset 0 2px 4px #0b2a5b30; transform:translateY(1px); }
      @media only screen and (max-width:600px) {
        .intro-copy, .intro-action { display:block !important; width:100% !important; }
        .intro-action { padding:16px 0 0 !important; text-align:left !important; }
      }
    </style>
  </head>
  <body style="margin:0; padding:0; background:#f4f7fb; font-family: Arial, Helvetica, sans-serif; color:#172033;">
    <div style="display:none; max-height:0; overflow:hidden;">${escapeHtml(subject)}</div>
    <div style="max-width:1120px; margin:0 auto; padding:28px 16px;">
      <div style="background:#ffffff; border:1px solid #d8e3ef; border-radius:12px; overflow:hidden;">
        <div style="background:#0b2a5b; padding:22px 28px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" border="0" style="width:100%; border-collapse:collapse;">
            <tr>
              <td style="vertical-align:middle;">
                ${logoUrl ? `<img src="${escapeHtml(logoUrl)}" alt="ByExpress" width="210" style="display:block; width:210px; max-width:100%; height:auto;" />` : `<div style="font-size:26px; font-weight:700;"><span style="color:#f05a3f;">By</span><span style="color:#ffffff;">Express</span></div>`}
              </td>
            </tr>
          </table>
        </div>

        <div style="padding:28px;">
          <table role="presentation" width="100%" cellspacing="0" cellpadding="0" style="width:100%; margin:0 0 24px;">
            <tr><td class="intro-copy" style="vertical-align:middle;">
              <p style="font-size:16px; line-height:1.5; margin:0 0 16px;">Hello,</p>
              <p style="font-size:16px; line-height:1.5; margin:0;">${view.introHtml ?? "Can i have your best price and service option for the transport below?"}</p>
            </td>
            ${view.actionHtml || (offerUrl ? `<td class="intro-action" align="right" style="width:180px; padding-left:20px; vertical-align:middle;">
              <table role="presentation" cellspacing="0" cellpadding="0"><tr><td bgcolor="#c7e8ff" style="background:#c7e8ff; border-radius:12px; mso-padding-alt:12px 20px;">
                <a class="offer-cta" href="${escapeHtml(offerUrl)}" style="display:inline-block; padding:12px 20px; border-radius:12px; background-color:#c7e8ff; font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Helvetica,Arial,sans-serif; font-size:15px; line-height:20px; font-weight:500; color:#12365b; text-decoration:none; white-space:nowrap;">Make an offer <span aria-hidden="true" style="margin-left:10px;">&#8599;</span></a>
              </td></tr></table>
            </td>` : "")}</tr>
          </table>

          <div style="border:1px solid #e2e8f0; border-radius:10px; background:#f8fafc; padding:18px 20px; margin:0 0 22px;">
            <div style="font-size:16px; line-height:1.4; font-weight:700; color:#64748b; text-transform:uppercase;">
              Load order: <span style="font-size:24px; font-weight:800; color:#0b2a5b; text-transform:none;">${escapeHtml(data.loadOrder)}</span>
            </div>
          </div>

          <table role="presentation" cellspacing="0" cellpadding="0" style="width:100%; border-collapse:collapse; margin:0 0 22px;">
            <tr>
              <td style="width:50%; vertical-align:top; padding:0 8px 0 0;">
                <div style="border:1px solid #e2e8f0; border-radius:10px; padding:16px;">
                  <div style="font-size:12px; font-weight:700; color:#2563eb; text-transform:uppercase; margin-bottom:8px;">Loading</div>
                  <div style="font-size:15px; line-height:1.6;">${formatLocation(data.loading)}</div>
                </div>
              </td>
              <td style="width:50%; vertical-align:top; padding:0 0 0 8px;">
                <div style="border:1px solid #e2e8f0; border-radius:10px; padding:16px;">
                  <div style="font-size:12px; font-weight:700; color:#2563eb; text-transform:uppercase; margin-bottom:8px;">Delivery</div>
                  <div style="font-size:15px; line-height:1.6;">${formatLocation(data.delivery)}</div>
                </div>
              </td>
            </tr>
          </table>

          <div style="border:1px solid #e2e8f0; border-radius:10px; padding:16px; margin:0 0 24px;">
            <div style="font-size:12px; font-weight:700; color:#2563eb; text-transform:uppercase; margin-bottom:8px;">Goods</div>
            ${formatGoodsHtml(data.goods)}
          </div>

          ${observations ? `<div style="border:1px solid #e2e8f0; border-radius:10px; padding:16px; margin:0 0 24px;">
            <div style="font-size:12px; font-weight:700; color:#2563eb; text-transform:uppercase; margin-bottom:8px;">Observations</div>
            <div style="font-size:15px; line-height:1.6; white-space:pre-line;">${escapeHtml(observations)}</div>
          </div>` : ""}

          <p style="font-size:16px; line-height:1.5; margin:0 0 24px;">${escapeHtml(view.closingText ?? "Thank you for your answer.")}</p>

          <p style="font-size:15px; line-height:1.5; margin:0;">Best regards,</p>
          <p style="font-size:15px; line-height:1.5; font-weight:700; color:#0b2a5b; margin:0;">ByExpress Spain &amp; France</p>
        </div>
      </div>

      ${data.unsubscribeUrl ? `<p style="font-size:13px; color:#64748b; line-height:1.5; margin:16px 4px 0;">If you do not want to receive our transport offers any more, please <a href="${escapeHtml(data.unsubscribeUrl)}" style="color:#2563eb;">click here</a>.</p>` : ""}
    </div>
  </body>
</html>`;

  return {
    subject,
    text,
    html,
  };
};

export const buildQuotationRequestEmail = data => buildQuotationEmail(data);
