import { AssignmentDashboard } from "@/components/assignment-dashboard";
import { getAssignmentRunInput } from "@/lib/server/assignment-run-service";

export const dynamic = "force-dynamic";

export default async function Home() {
  const { payload, dataSource } = await getAssignmentRunInput();
  return <AssignmentDashboard payload={payload} dataSource={dataSource} />;
}
