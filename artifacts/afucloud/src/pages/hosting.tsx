import HostingPage from '@/screens/hosting';
import { ProtectedPage } from '@/components/route-shell';

export default function HostingRoute() {
  return <ProtectedPage><HostingPage /></ProtectedPage>;
}
