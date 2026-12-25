import ProjectDetailPage from '@/screens/project-detail';
import { ProtectedPage } from '@/components/route-shell';

// The project id is a query parameter (`/projects/detail?id=…`) because the
// app is statically exported and project ids only exist at runtime.
export default function ProjectDetailRoute() {
  return <ProtectedPage><ProjectDetailPage /></ProtectedPage>;
}
