const crypto = require('node:crypto');
const env = require('../config/env');

function getSigningSecret() {
  return process.env.RX_SIGNING_SECRET || env.jwt?.secret || 'medlink-rx-signing-secret';
}

function buildPrescriptionNo(prescriptionId) {
  const yr = new Date().getFullYear();
  return `RX-${yr}-${String(prescriptionId).padStart(6, '0')}`;
}

function signPrescriptionData({ prescriptionId, visitId, drugId, prescribedBy, prescriberName, licenseNo = null, signedAtIso = null }) {
  const rxNo = buildPrescriptionNo(prescriptionId);
  const ts = signedAtIso || new Date().toISOString();
  const canonical = `${prescriptionId}|${rxNo}|${visitId}|${drugId}|${prescribedBy}|${ts}`;
  const secret = getSigningSecret();
  const qrToken = crypto.createHmac('sha256', secret).update(`QR:${canonical}`).digest('hex');
  const digitalSignatureHash = crypto.createHmac('sha256', secret).update(`SIG:${canonical}`).digest('hex');

  return {
    prescription_no: rxNo,
    qr_verification_token: qrToken,
    digital_signature_hash: digitalSignatureHash,
    signed_by: Number(prescribedBy),
    signed_at: ts.slice(0, 19).replace('T', ' '),
    prescriber_name_snapshot: prescriberName || null,
    prescriber_license_snapshot: licenseNo || null,
  };
}

function verifyPrescriptionQrToken({ prescriptionRow, token }) {
  if (!prescriptionRow || !prescriptionRow.qr_verification_token || !token) return false;
  const expected = Buffer.from(String(prescriptionRow.qr_verification_token), 'utf8');
  const actual = Buffer.from(String(token), 'utf8');
  if (expected.length !== actual.length) return false;
  return crypto.timingSafeEqual(expected, actual);
}

module.exports = {
  buildPrescriptionNo,
  signPrescriptionData,
  verifyPrescriptionQrToken,
};
