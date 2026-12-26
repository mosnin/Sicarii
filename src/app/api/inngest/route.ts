import { serve } from "inngest/next";
import { inngest } from "@/lib/inngest";
import { functions } from "@/inngest/functions";
import { outreachSendFunctions } from "@/inngest/outreach-send";
import { outreachInboxFunctions } from "@/inngest/outreach-inbox";
import { outreachCampaignsFunctions } from "@/inngest/outreach-campaigns";
import { channelsFunctions } from "@/inngest/channels";
import { prospectingFunctions } from "@/inngest/prospecting";

export const { GET, POST, PUT } = serve({
  client: inngest,
  functions: [...functions, ...outreachSendFunctions, ...outreachInboxFunctions, ...outreachCampaignsFunctions, ...channelsFunctions, ...prospectingFunctions],
});
