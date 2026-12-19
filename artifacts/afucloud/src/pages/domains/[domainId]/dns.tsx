import type { GetServerSideProps } from 'next';
import DomainDnsPage from '@/screens/domain-dns';
import { ProtectedPage } from '@/components/route-shell';

// Rendered per request: the page reads the domain id from the router and the
// signed-in session, which are not available during static prerender.
export const getServerSideProps: GetServerSideProps = async () => ({ props: {} });

export default function DomainDnsRoute() {
  return <ProtectedPage><DomainDnsPage /></ProtectedPage>;
}
