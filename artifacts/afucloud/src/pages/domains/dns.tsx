import DomainDnsPage from '@/screens/domain-dns';
import { ProtectedPage } from '@/components/route-shell';

// The domain id is a query parameter (`/domains/dns?domainId=…`) because the
// app is statically exported and domain ids only exist at runtime.
export default function DomainDnsRoute() {
  return <ProtectedPage><DomainDnsPage /></ProtectedPage>;
}
