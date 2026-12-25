/**
 * Text the Domains screen copies for a hostname. A root domain carries its www
 * host, so the whole DNS configuration is read and copied as one block instead
 * of one target value at a time.
 */

export type DnsRecordSource = {
  hostname: string;
  apex?: boolean;
  dnsRecord: { type: string; name: string; value: string; values?: string[] };
  www?: DnsRecordSource | null;
};

/** Every address a hostname must point at, so an A record is never half-shown. */
export function dnsRecordValues(domain: DnsRecordSource): string[] {
  return domain.dnsRecord.values?.length ? domain.dnsRecord.values : [domain.dnsRecord.value];
}

/** One line per record: its type, the name to enter, and every target. */
function recordLine(domain: DnsRecordSource): string {
  const name = domain.apex ? '@' : domain.dnsRecord.name;
  return `${domain.dnsRecord.type} ${name} ${dnsRecordValues(domain).join(', ')}`;
}

/** Every record the site needs, so the whole configuration copies in one go. */
export function dnsConfigurationText(domain: DnsRecordSource): string {
  return [domain, ...(domain.www ? [domain.www] : [])].map(recordLine).join('\n');
}
