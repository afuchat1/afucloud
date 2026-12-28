/**
 * The registrar wants a phone number as "+<calling code>.<national number>".
 * The form never inserts that dot while the person types — rewriting the field
 * on every keystroke moved the caret to the end — so the number is kept exactly
 * as typed and the dot is added only when it is sent to the registrar.
 */

/** ISO 3166-1 alpha-2 country code → international calling code. */
const CALLING_CODES: Record<string, string> = {
  AD: '376',
  AE: '971',
  AF: '93',
  AG: '1',
  AI: '1',
  AL: '355',
  AM: '374',
  AO: '244',
  AR: '54',
  AS: '1',
  AT: '43',
  AU: '61',
  AW: '297',
  AX: '358',
  AZ: '994',
  BA: '387',
  BB: '1',
  BD: '880',
  BE: '32',
  BF: '226',
  BG: '359',
  BH: '973',
  BI: '257',
  BJ: '229',
  BL: '590',
  BM: '1',
  BN: '673',
  BO: '591',
  BQ: '599',
  BR: '55',
  BS: '1',
  BT: '975',
  BW: '267',
  BY: '375',
  BZ: '501',
  CA: '1',
  CC: '61',
  CD: '243',
  CF: '236',
  CG: '242',
  CH: '41',
  CI: '225',
  CK: '682',
  CL: '56',
  CM: '237',
  CN: '86',
  CO: '57',
  CR: '506',
  CU: '53',
  CV: '238',
  CW: '599',
  CX: '61',
  CY: '357',
  CZ: '420',
  DE: '49',
  DJ: '253',
  DK: '45',
  DM: '1',
  DO: '1',
  DZ: '213',
  EC: '593',
  EE: '372',
  EG: '20',
  EH: '212',
  ER: '291',
  ES: '34',
  ET: '251',
  FI: '358',
  FJ: '679',
  FK: '500',
  FM: '691',
  FO: '298',
  FR: '33',
  GA: '241',
  GB: '44',
  GD: '1',
  GE: '995',
  GF: '594',
  GG: '441',
  GH: '233',
  GI: '350',
  GL: '299',
  GM: '220',
  GN: '224',
  GP: '590',
  GQ: '240',
  GR: '30',
  GT: '502',
  GU: '1',
  GW: '245',
  GY: '592',
  HK: '852',
  HN: '504',
  HR: '385',
  HT: '509',
  HU: '36',
  ID: '62',
  IE: '353',
  IL: '972',
  IM: '441',
  IN: '91',
  IO: '246',
  IQ: '964',
  IR: '98',
  IS: '354',
  IT: '39',
  JE: '441',
  JM: '1',
  JO: '962',
  JP: '81',
  KE: '254',
  KG: '996',
  KH: '855',
  KI: '686',
  KM: '269',
  KN: '1',
  KP: '850',
  KR: '82',
  KW: '965',
  KY: '1',
  KZ: '7',
  LA: '856',
  LB: '961',
  LC: '1',
  LI: '423',
  LK: '94',
  LR: '231',
  LS: '266',
  LT: '370',
  LU: '352',
  LV: '371',
  LY: '218',
  MA: '212',
  MC: '377',
  MD: '373',
  ME: '382',
  MF: '590',
  MG: '261',
  MH: '692',
  MK: '389',
  ML: '223',
  MM: '95',
  MN: '976',
  MO: '853',
  MP: '1',
  MQ: '596',
  MR: '222',
  MS: '1',
  MT: '356',
  MU: '230',
  MV: '960',
  MW: '265',
  MX: '52',
  MY: '60',
  MZ: '258',
  NA: '264',
  NC: '687',
  NE: '227',
  NF: '672',
  NG: '234',
  NI: '505',
  NL: '31',
  NO: '47',
  NP: '977',
  NR: '674',
  NU: '683',
  NZ: '64',
  OM: '968',
  PA: '507',
  PE: '51',
  PF: '689',
  PG: '675',
  PH: '63',
  PK: '92',
  PL: '48',
  PM: '508',
  PN: '870',
  PR: '1',
  PS: '970',
  PT: '351',
  PW: '680',
  PY: '595',
  QA: '974',
  RE: '262',
  RO: '40',
  RS: '381',
  RU: '7',
  RW: '250',
  SA: '966',
  SB: '677',
  SC: '248',
  SD: '249',
  SE: '46',
  SG: '65',
  SH: '290',
  SI: '386',
  SJ: '47',
  SK: '421',
  SL: '232',
  SM: '378',
  SN: '221',
  SO: '252',
  SR: '597',
  SS: '211',
  ST: '239',
  SV: '503',
  SX: '599',
  SY: '963',
  SZ: '268',
  TC: '1',
  TD: '235',
  TG: '228',
  TH: '66',
  TJ: '992',
  TK: '690',
  TL: '670',
  TM: '993',
  TN: '216',
  TO: '676',
  TR: '90',
  TT: '1',
  TV: '688',
  TW: '886',
  TZ: '255',
  UA: '380',
  UG: '256',
  UM: '1',
  US: '1',
  UY: '598',
  UZ: '998',
  VA: '379',
  VC: '1',
  VE: '58',
  VG: '1',
  VI: '1',
  VN: '84',
  VU: '678',
  WF: '681',
  WS: '685',
  YE: '967',
  YT: '262',
  ZA: '27',
  ZM: '260',
  ZW: '263',
};

const CALLING_CODE_SET = new Set(Object.values(CALLING_CODES));

function callingCodeFor(countryCode: string): string {
  return CALLING_CODES[countryCode.trim().toUpperCase()] ?? '';
}

/** The longest calling code the digits start with, if any. */
function leadingCallingCode(digits: string): string {
  for (const length of [3, 2, 1]) {
    const prefix = digits.slice(0, length);
    if (prefix.length === length && CALLING_CODE_SET.has(prefix)) return prefix;
  }
  return '';
}

/**
 * Writes a typed phone number in the registrar's dotted form: the calling code,
 * a dot, then the national number. A leading trunk zero ("0700…") is dropped in
 * favour of the country's calling code, and a dot typed by hand wins over the
 * country's own code.
 */
export function formatRegistrantPhone(value: string, countryCode = ''): string {
  const typed = value.trim();
  const digits = typed.replace(/\D/g, '');
  if (!digits) return typed.startsWith('+') ? '+' : '';
  const mapped = callingCodeFor(countryCode);

  // No "+" yet: the digits are a national number for the chosen country.
  if (!typed.startsWith('+')) {
    const national = digits.replace(/^0+/, '');
    if (mapped) return national ? `+${mapped}.${national}` : `+${mapped}`;
    const callingCode = digits.slice(0, Math.min(digits.length, 3));
    const rest = digits.slice(callingCode.length);
    return rest ? `+${callingCode}.${rest}` : `+${callingCode}`;
  }

  const dot = typed.indexOf('.');
  let callingCode = dot > 0 ? typed.slice(0, dot).replace(/\D/g, '').slice(0, 3) : '';
  if (!callingCode) {
    callingCode = mapped && digits.startsWith(mapped) ? mapped : leadingCallingCode(digits);
  }
  if (!callingCode) callingCode = digits.slice(0, Math.min(digits.length, 3));
  const national = digits.slice(callingCode.length);
  return national ? `+${callingCode}.${national}` : `+${callingCode}`;
}

/**
 * The same number as the field shows it: the calling code and the digits with no
 * dot, so nothing is rewritten under the caret while the person types.
 */
export function phoneForInput(value: string, countryCode = ''): string {
  return formatRegistrantPhone(value, countryCode).replace('.', '');
}

/**
 * Moves an existing number to another country's calling code. The national
 * digits stay, the old calling code is replaced, and the field still shows no dot.
 */
export function withCountryCallingCode(value: string, countryCode: string, fromCountryCode = ''): string {
  const callingCode = callingCodeFor(countryCode);
  if (!callingCode) return value;
  const digits = value.replace(/\D/g, '');
  if (!digits) return `+${callingCode}`;
  const from = callingCodeFor(fromCountryCode);
  const dot = value.indexOf('.');
  let national: string;
  if (dot >= 0) {
    national = value.slice(dot + 1).replace(/\D/g, '');
  } else if (from && digits.startsWith(from)) {
    national = digits.slice(from.length);
  } else if (value.trim().startsWith('+')) {
    national = digits.slice((leadingCallingCode(digits) || digits.slice(0, 3)).length);
  } else {
    national = digits.replace(/^0+/, '');
  }
  return national ? `+${callingCode}${national}` : `+${callingCode}`;
}

let regionNames: Intl.DisplayNames | null = null;

/** The country's everyday name, falling back to its two-letter code. */
export function countryName(countryCode: string): string {
  if (!regionNames) {
    try {
      regionNames = new Intl.DisplayNames(['en'], { type: 'region' });
    } catch {
      regionNames = null;
    }
  }
  try {
    return regionNames?.of(countryCode) ?? countryCode;
  } catch {
    return countryCode;
  }
}

/** Every country the registrar can file, by name, with its calling code. */
export const COUNTRY_OPTIONS = Object.keys(CALLING_CODES)
  .map(code => ({ code, name: countryName(code), callingCode: CALLING_CODES[code] }))
  .sort((left, right) => left.name.localeCompare(right.name));
