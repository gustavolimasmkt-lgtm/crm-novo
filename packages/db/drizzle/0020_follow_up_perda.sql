ALTER TABLE "deals" ADD COLUMN "follow_up_on" date;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "follow_up_daily" boolean DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE "deals" ADD COLUMN "lost_reason" text;