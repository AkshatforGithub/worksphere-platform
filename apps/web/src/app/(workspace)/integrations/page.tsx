import type { Metadata } from "next";
import { Suspense } from "react";
import { PageHeader, PageSkeleton } from "@/components/ui/feedback";
import { IntegrationsSettings } from "@/features/integrations/integrations-settings";
import { createApiTokenAction, revokeApiTokenAction, revokeCalendarFeedAction, rotateCalendarFeedAction, setEmailPreferenceAction } from "@/server/actions";
import { getIntegrations } from "@/server/data/integrations";

export const metadata: Metadata = { title: "Integrations" };

export default function IntegrationsPage() {
  return (
    <>
      <PageHeader title="integrations" description="Email, your calendar, and AI clients that work with WorkSphere on your behalf." />
      <Suspense fallback={<PageSkeleton label="Loading integrations" />}>
        <Settings />
      </Suspense>
    </>
  );
}

async function Settings() {
  return (
    <IntegrationsSettings
      initial={await getIntegrations()}
      setEmailAction={setEmailPreferenceAction}
      rotateFeedAction={rotateCalendarFeedAction}
      revokeFeedAction={revokeCalendarFeedAction}
      createTokenAction={createApiTokenAction}
      revokeTokenAction={revokeApiTokenAction}
    />
  );
}
