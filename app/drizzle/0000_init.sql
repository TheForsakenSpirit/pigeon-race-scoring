CREATE TABLE "races" (
	"race_id" text PRIMARY KEY NOT NULL,
	"release_at" timestamp (3) with time zone NOT NULL,
	"entries" jsonb NOT NULL,
	"distances_m" jsonb NOT NULL,
	"payload" jsonb NOT NULL,
	"received_at" timestamp (3) with time zone DEFAULT now() NOT NULL
);
--> statement-breakpoint
CREATE TABLE "ring_links" (
	"old_ring" text NOT NULL,
	"new_ring" text NOT NULL,
	"payload" jsonb NOT NULL,
	"received_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "ring_links_old_ring_new_ring_pk" PRIMARY KEY("old_ring","new_ring")
);
--> statement-breakpoint
CREATE TABLE "timer_events" (
	"timer_id" text NOT NULL,
	"seq" bigint NOT NULL,
	"type" text NOT NULL,
	"race_id" text,
	"ring" text,
	"clock" timestamp (3) with time zone NOT NULL,
	"true_time" timestamp (3) with time zone,
	"payload" jsonb NOT NULL,
	"received_at" timestamp (3) with time zone DEFAULT now() NOT NULL,
	CONSTRAINT "timer_events_timer_id_seq_pk" PRIMARY KEY("timer_id","seq"),
	CONSTRAINT "timer_events_type_check" CHECK ("timer_events"."type" in ('arrival', 'power_on', 'clock_check')),
	CONSTRAINT "timer_events_seq_check" CHECK ("timer_events"."seq" >= 0),
	CONSTRAINT "timer_events_arrival_fields_check" CHECK (("timer_events"."type" = 'arrival') = ("timer_events"."race_id" is not null and "timer_events"."ring" is not null)),
	CONSTRAINT "timer_events_true_time_check" CHECK (("timer_events"."type" = 'clock_check') = ("timer_events"."true_time" is not null))
);
--> statement-breakpoint
CREATE INDEX "ring_links_new_ring_idx" ON "ring_links" USING btree ("new_ring");--> statement-breakpoint
CREATE INDEX "timer_events_race_idx" ON "timer_events" USING btree ("race_id","timer_id") WHERE "timer_events"."race_id" is not null;