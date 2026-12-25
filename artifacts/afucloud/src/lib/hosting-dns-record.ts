/**
 * Text the Domains screen copies for a hostname. Records are copied one at a
 * time, so a customer pastes each record's target into its own DNS field.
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

/** The one record this hostname copies, one target per line. */
export function dnsRecordTargets(domain: DnsRecordSource): string {
  return dnsRecordValues(domain).join('\n');
}

/** The name to enter at the DNS provider: `@` for a root domain. */
export function dnsRecordName(domain: DnsRecordSource): string {
  return domain.apex ? '@' : domain.dnsRecord.name;
}

/** The records a domain card lists: the domain itself, then its www host. */
export function dnsRecords(domain: DnsRecordSource): DnsRecordSource[] {
  return [domain, ...(domain.www ? [domain.www] : [])];
}
