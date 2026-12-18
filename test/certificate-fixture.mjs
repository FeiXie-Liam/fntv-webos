import { generateKeyPairSync, randomBytes, sign, createHash } from 'node:crypto';
// RFC 5280 fixture generated in memory. Private keys never enter the repository or a file.
function der(tag, bytes) {
  const data = Buffer.isBuffer(bytes) ? bytes : Buffer.concat(bytes);
  let length = data.length,
    encoded = [];
  if (length < 128) encoded = [length];
  else {
    while (length) {
      encoded.unshift(length & 255);
      length >>>= 8;
    }
    encoded.unshift(0x80 | encoded.length);
  }
  return Buffer.concat([Buffer.from([tag, ...encoded]), data]);
}
const sequence = (...values) => der(0x30, values);
const oid = (hex) => der(0x06, Buffer.from(hex, 'hex'));
const algorithm = sequence(oid('2a864886f70d01010b'), der(0x05, Buffer.alloc(0)));
function name(value) {
  return sequence(der(0x31, sequence(oid('550403'), der(0x0c, Buffer.from(value)))));
}
function time(date) {
  return der(
    0x18,
    Buffer.from(
      date
        .toISOString()
        .replace(/[-:T]/g, '')
        .replace(/\.\d+Z$/, 'Z'),
    ),
  );
}
export function testCertificate({
  name: commonName = 'localhost',
  validFrom = Date.now() - 60000,
  validTo = Date.now() + 86400000,
} = {}) {
  const pair = generateKeyPairSync('rsa', { modulusLength: 2048 });
  const serial = randomBytes(16);
  serial[0] = serial[0] & 0x7f || 1;
  const san = sequence(der(0x82, Buffer.from('localhost')), der(0x87, Buffer.from([127, 0, 0, 1])));
  const extensions = der(0xa3, sequence(sequence(oid('551d11'), der(0x04, san))));
  const subject = name(commonName);
  const tbs = sequence(
    der(0xa0, der(0x02, Buffer.from([2]))),
    der(0x02, serial),
    algorithm,
    subject,
    sequence(time(new Date(validFrom)), time(new Date(validTo))),
    subject,
    pair.publicKey.export({ format: 'der', type: 'spki' }),
    extensions,
  );
  const signature = sign('sha256', tbs, pair.privateKey);
  const certificate = sequence(
    tbs,
    algorithm,
    der(0x03, Buffer.concat([Buffer.from([0]), signature])),
  );
  const cert =
    '-----BEGIN CERTIFICATE-----\n' +
    certificate
      .toString('base64')
      .match(/.{1,64}/g)
      .join('\n') +
    '\n-----END CERTIFICATE-----\n';
  return {
    cert,
    key: pair.privateKey.export({ format: 'pem', type: 'pkcs8' }),
    fingerprint: createHash('sha256').update(certificate).digest('hex'),
    validFrom,
    validTo,
  };
}
