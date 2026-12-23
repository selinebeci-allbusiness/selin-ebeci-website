-- Coorabell scheduling tables copied from Bloom Yoga Ballina. No customer records are copied.
create schema yoga;
revoke all on schema yoga from public, anon, authenticated;
grant usage on schema yoga to service_role;
set local search_path = yoga, pg_catalog;

create table yoga.class_bookings (
  id uuid default gen_random_uuid() not null,
  session_id uuid not null,
  student_id uuid not null,
  status text default 'booked'::text not null,
  paid_with text default 'pass'::text not null,
  student_pass_id uuid,
  membership_id uuid,
  payment_id uuid,
  checked_in_at timestamp with time zone,
  canceled_at timestamp with time zone,
  manage_token uuid default gen_random_uuid() not null,
  source text default 'web'::text not null,
  momence_booking_id bigint,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);
alter table yoga.class_bookings enable row level security;

create table yoga.class_series (
  id uuid default gen_random_uuid() not null,
  kind text default 'class'::text not null,
  style_id uuid not null,
  teacher_id uuid,
  location_id uuid,
  title text,
  weekday smallint,
  monthly_weeks smallint[],
  start_time time without time zone not null,
  duration_minutes integer not null,
  capacity integer default 6 not null,
  price_cents integer,
  member_price_cents integer,
  valid_from date default CURRENT_DATE not null,
  valid_until date,
  is_active boolean default true not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);
alter table yoga.class_series enable row level security;

create table yoga.class_sessions (
  id uuid default gen_random_uuid() not null,
  series_id uuid,
  kind text default 'class'::text not null,
  style_id uuid not null,
  teacher_id uuid,
  location_id uuid,
  title text,
  description text,
  starts_at timestamp with time zone not null,
  ends_at timestamp with time zone not null,
  capacity integer default 6 not null,
  price_cents integer,
  member_price_cents integer,
  status text default 'scheduled'::text not null,
  cancel_reason text,
  momence_session_id bigint,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);
alter table yoga.class_sessions enable row level security;

create table yoga.class_styles (
  id uuid default gen_random_uuid() not null,
  slug text not null,
  name text not null,
  description text,
  color text,
  is_active boolean default true not null,
  sort_order integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);
alter table yoga.class_styles enable row level security;

create table yoga.coupons (
  id uuid default gen_random_uuid() not null,
  code text not null,
  name text,
  percent_off numeric(5,2),
  amount_off_cents integer,
  valid_from timestamp with time zone,
  valid_until timestamp with time zone,
  max_uses integer,
  times_used integer default 0 not null,
  is_active boolean default true not null,
  created_at timestamp with time zone default now() not null
);
alter table yoga.coupons enable row level security;

create table yoga.email_outbox (
  id uuid default gen_random_uuid() not null,
  kind text not null,
  student_id uuid,
  payment_id uuid,
  booking_id uuid,
  to_email text,
  subject text,
  status text default 'pending'::text not null,
  error text,
  provider_id text,
  attempts integer default 0 not null,
  created_at timestamp with time zone default now() not null,
  sent_at timestamp with time zone,
  student_pass_id uuid,
  send_after timestamp with time zone default now() not null
);
alter table yoga.email_outbox enable row level security;

create table yoga.locations (
  id uuid default gen_random_uuid() not null,
  name text not null,
  address text,
  directions text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);
alter table yoga.locations enable row level security;

create table yoga.memberships (
  id uuid default gen_random_uuid() not null,
  student_id uuid not null,
  product_id uuid not null,
  status text default 'active'::text not null,
  started_at timestamp with time zone default now() not null,
  current_period_end timestamp with time zone,
  paused_until date,
  canceled_at timestamp with time zone,
  stripe_subscription_id text,
  momence_id bigint,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);
alter table yoga.memberships enable row level security;

create table yoga.payments (
  id uuid default gen_random_uuid() not null,
  student_id uuid,
  product_id uuid,
  student_pass_id uuid,
  membership_id uuid,
  coupon_id uuid,
  amount_cents integer not null,
  refunded_cents integer default 0 not null,
  currency text default 'AUD'::text not null,
  status text default 'pending'::text not null,
  method text default 'stripe'::text not null,
  stripe_checkout_session_id text,
  stripe_payment_intent_id text,
  stripe_invoice_id text,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);
alter table yoga.payments enable row level security;

create table yoga.products (
  id uuid default gen_random_uuid() not null,
  slug text not null,
  name text not null,
  description text,
  kind text not null,
  price_cents integer default 0 not null,
  currency text default 'AUD'::text not null,
  credits integer,
  valid_days integer,
  billing_interval text,
  one_per_student boolean default false not null,
  applies_to text[] default '{class}'::text[] not null,
  is_active boolean default true not null,
  sort_order integer default 0 not null,
  stripe_price_id text,
  momence_product_id bigint,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  is_public boolean default true not null
);
alter table yoga.products enable row level security;

create table yoga.student_passes (
  id uuid default gen_random_uuid() not null,
  student_id uuid not null,
  product_id uuid not null,
  credits_total integer,
  credits_used integer default 0 not null,
  starts_at timestamp with time zone default now() not null,
  expires_at timestamp with time zone,
  status text default 'active'::text not null,
  momence_id bigint,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);
alter table yoga.student_passes enable row level security;

create table yoga.students (
  id uuid default gen_random_uuid() not null,
  first_name text not null,
  last_name text,
  email text,
  phone text,
  birth_date date,
  emergency_contact text,
  health_notes text,
  internal_notes text,
  how_found_us text,
  marketing_opt_in boolean default false not null,
  stripe_customer_id text,
  source text default 'web'::text not null,
  momence_member_id bigint,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null,
  user_id uuid
);
alter table yoga.students enable row level security;

create table yoga.teachers (
  id uuid default gen_random_uuid() not null,
  name text not null,
  bio text,
  email text,
  photo_url text,
  is_active boolean default true not null,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);
alter table yoga.teachers enable row level security;

create table yoga.waitlist_entries (
  id uuid default gen_random_uuid() not null,
  session_id uuid not null,
  student_id uuid not null,
  status text default 'waiting'::text not null,
  offered_at timestamp with time zone,
  offer_expires_at timestamp with time zone,
  created_at timestamp with time zone default now() not null,
  updated_at timestamp with time zone default now() not null
);
alter table yoga.waitlist_entries enable row level security;

create table yoga.waiver_signatures (
  id uuid default gen_random_uuid() not null,
  waiver_id uuid not null,
  student_id uuid not null,
  signed_name text not null,
  signed_at timestamp with time zone default now() not null,
  ip_address inet
);
alter table yoga.waiver_signatures enable row level security;

create table yoga.waivers (
  id uuid default gen_random_uuid() not null,
  title text not null,
  body_md text not null,
  version integer default 1 not null,
  is_current boolean default false not null,
  created_at timestamp with time zone default now() not null
);
alter table yoga.waivers enable row level security;

alter table yoga.class_bookings add constraint class_bookings_pkey PRIMARY KEY (id);
alter table yoga.class_series add constraint class_series_pkey PRIMARY KEY (id);
alter table yoga.class_sessions add constraint class_sessions_pkey PRIMARY KEY (id);
alter table yoga.class_styles add constraint class_styles_pkey PRIMARY KEY (id);
alter table yoga.coupons add constraint coupons_pkey PRIMARY KEY (id);
alter table yoga.email_outbox add constraint email_outbox_pkey PRIMARY KEY (id);
alter table yoga.locations add constraint locations_pkey PRIMARY KEY (id);
alter table yoga.memberships add constraint memberships_pkey PRIMARY KEY (id);
alter table yoga.payments add constraint payments_pkey PRIMARY KEY (id);
alter table yoga.products add constraint products_pkey PRIMARY KEY (id);
alter table yoga.student_passes add constraint student_passes_pkey PRIMARY KEY (id);
alter table yoga.students add constraint students_pkey PRIMARY KEY (id);
alter table yoga.teachers add constraint teachers_pkey PRIMARY KEY (id);
alter table yoga.waitlist_entries add constraint waitlist_entries_pkey PRIMARY KEY (id);
alter table yoga.waiver_signatures add constraint waiver_signatures_pkey PRIMARY KEY (id);
alter table yoga.waivers add constraint waivers_pkey PRIMARY KEY (id);
alter table yoga.class_bookings add constraint class_bookings_manage_token_key UNIQUE (manage_token);
alter table yoga.class_bookings add constraint class_bookings_momence_booking_id_key UNIQUE (momence_booking_id);
alter table yoga.class_sessions add constraint class_sessions_momence_session_id_key UNIQUE (momence_session_id);
alter table yoga.class_styles add constraint class_styles_slug_key UNIQUE (slug);
alter table yoga.coupons add constraint coupons_code_key UNIQUE (code);
alter table yoga.memberships add constraint memberships_momence_id_key UNIQUE (momence_id);
alter table yoga.memberships add constraint memberships_stripe_subscription_id_key UNIQUE (stripe_subscription_id);
alter table yoga.payments add constraint payments_stripe_checkout_session_id_key UNIQUE (stripe_checkout_session_id);
alter table yoga.payments add constraint payments_stripe_invoice_id_key UNIQUE (stripe_invoice_id);
alter table yoga.payments add constraint payments_stripe_payment_intent_id_key UNIQUE (stripe_payment_intent_id);
alter table yoga.products add constraint products_momence_product_id_key UNIQUE (momence_product_id);
alter table yoga.products add constraint products_slug_key UNIQUE (slug);
alter table yoga.student_passes add constraint student_passes_momence_id_key UNIQUE (momence_id);
alter table yoga.students add constraint students_momence_member_id_key UNIQUE (momence_member_id);
alter table yoga.students add constraint students_stripe_customer_id_key UNIQUE (stripe_customer_id);
alter table yoga.students add constraint students_user_id_key UNIQUE (user_id);
alter table yoga.waiver_signatures add constraint waiver_signatures_waiver_id_student_id_key UNIQUE (waiver_id, student_id);
alter table yoga.class_bookings add constraint class_bookings_paid_with_check CHECK ((paid_with = ANY (ARRAY['pass'::text, 'membership'::text, 'intro_offer'::text, 'payment'::text, 'free'::text, 'comp'::text])));
alter table yoga.class_bookings add constraint class_bookings_source_check CHECK ((source = ANY (ARRAY['web'::text, 'admin'::text, 'waitlist'::text, 'momence_import'::text])));
alter table yoga.class_bookings add constraint class_bookings_status_check CHECK ((status = ANY (ARRAY['booked'::text, 'attended'::text, 'no_show'::text, 'late_cancel'::text, 'canceled'::text])));
alter table yoga.class_series add constraint class_series_capacity_check CHECK ((capacity > 0));
alter table yoga.class_series add constraint class_series_duration_minutes_check CHECK ((duration_minutes > 0));
alter table yoga.class_series add constraint class_series_kind_check CHECK ((kind = ANY (ARRAY['class'::text, 'workshop'::text])));
alter table yoga.class_series add constraint class_series_weekday_check CHECK (((weekday >= 0) AND (weekday <= 6)));
alter table yoga.class_sessions add constraint class_sessions_capacity_check CHECK ((capacity > 0));
alter table yoga.class_sessions add constraint class_sessions_check CHECK ((ends_at > starts_at));
alter table yoga.class_sessions add constraint class_sessions_kind_check CHECK ((kind = ANY (ARRAY['class'::text, 'workshop'::text, 'private'::text])));
alter table yoga.class_sessions add constraint class_sessions_status_check CHECK ((status = ANY (ARRAY['scheduled'::text, 'canceled'::text])));
alter table yoga.coupons add constraint coupons_amount_off_cents_check CHECK (((amount_off_cents IS NULL) OR (amount_off_cents > 0)));
alter table yoga.coupons add constraint coupons_check CHECK (((percent_off IS NULL) <> (amount_off_cents IS NULL)));
alter table yoga.coupons add constraint coupons_percent_off_check CHECK (((percent_off IS NULL) OR ((percent_off > (0)::numeric) AND (percent_off <= (100)::numeric))));
alter table yoga.email_outbox add constraint email_outbox_kind_check CHECK ((kind = ANY (ARRAY['receipt'::text, 'booking_confirmation'::text, 'pass_finished'::text, 'free_class_offer'::text])));
alter table yoga.email_outbox add constraint email_outbox_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'sent'::text, 'failed'::text, 'skipped'::text])));
alter table yoga.memberships add constraint memberships_status_check CHECK ((status = ANY (ARRAY['active'::text, 'paused'::text, 'past_due'::text, 'canceled'::text])));
alter table yoga.payments add constraint payments_method_check CHECK ((method = ANY (ARRAY['stripe'::text, 'cash'::text, 'bank_transfer'::text, 'momence_import'::text, 'other'::text])));
alter table yoga.payments add constraint payments_status_check CHECK ((status = ANY (ARRAY['pending'::text, 'succeeded'::text, 'failed'::text, 'refunded'::text, 'partially_refunded'::text])));
alter table yoga.products add constraint products_billing_interval_check CHECK ((billing_interval = ANY (ARRAY['week'::text, 'month'::text, 'year'::text])));
alter table yoga.products add constraint products_credits_check CHECK (((credits IS NULL) OR (credits > 0)));
alter table yoga.products add constraint products_kind_check CHECK ((kind = ANY (ARRAY['drop_in'::text, 'class_pass'::text, 'membership'::text, 'intro_offer'::text, 'workshop'::text, 'private_plan'::text, 'gift_card'::text])));
alter table yoga.products add constraint products_price_cents_check CHECK ((price_cents >= 0));
alter table yoga.student_passes add constraint student_passes_check CHECK (((credits_total IS NULL) OR (credits_used <= credits_total)));
alter table yoga.student_passes add constraint student_passes_status_check CHECK ((status = ANY (ARRAY['active'::text, 'used_up'::text, 'expired'::text, 'refunded'::text])));
alter table yoga.students add constraint students_source_check CHECK ((source = ANY (ARRAY['web'::text, 'admin'::text, 'momence_import'::text, 'acuity_import'::text])));
alter table yoga.waitlist_entries add constraint waitlist_entries_status_check CHECK ((status = ANY (ARRAY['waiting'::text, 'offered'::text, 'accepted'::text, 'expired'::text, 'removed'::text])));
alter table yoga.class_bookings add constraint class_bookings_membership_id_fkey FOREIGN KEY (membership_id) REFERENCES yoga.memberships(id) ON DELETE SET NULL;
alter table yoga.class_bookings add constraint class_bookings_payment_id_fkey FOREIGN KEY (payment_id) REFERENCES yoga.payments(id) ON DELETE SET NULL;
alter table yoga.class_bookings add constraint class_bookings_session_id_fkey FOREIGN KEY (session_id) REFERENCES yoga.class_sessions(id) ON DELETE RESTRICT;
alter table yoga.class_bookings add constraint class_bookings_student_id_fkey FOREIGN KEY (student_id) REFERENCES yoga.students(id) ON DELETE RESTRICT;
alter table yoga.class_bookings add constraint class_bookings_student_pass_id_fkey FOREIGN KEY (student_pass_id) REFERENCES yoga.student_passes(id) ON DELETE SET NULL;
alter table yoga.class_series add constraint class_series_location_id_fkey FOREIGN KEY (location_id) REFERENCES yoga.locations(id) ON DELETE SET NULL;
alter table yoga.class_series add constraint class_series_style_id_fkey FOREIGN KEY (style_id) REFERENCES yoga.class_styles(id) ON DELETE RESTRICT;
alter table yoga.class_series add constraint class_series_teacher_id_fkey FOREIGN KEY (teacher_id) REFERENCES yoga.teachers(id) ON DELETE SET NULL;
alter table yoga.class_sessions add constraint class_sessions_location_id_fkey FOREIGN KEY (location_id) REFERENCES yoga.locations(id) ON DELETE SET NULL;
alter table yoga.class_sessions add constraint class_sessions_series_id_fkey FOREIGN KEY (series_id) REFERENCES yoga.class_series(id) ON DELETE SET NULL;
alter table yoga.class_sessions add constraint class_sessions_style_id_fkey FOREIGN KEY (style_id) REFERENCES yoga.class_styles(id) ON DELETE RESTRICT;
alter table yoga.class_sessions add constraint class_sessions_teacher_id_fkey FOREIGN KEY (teacher_id) REFERENCES yoga.teachers(id) ON DELETE SET NULL;
alter table yoga.email_outbox add constraint email_outbox_booking_id_fkey FOREIGN KEY (booking_id) REFERENCES yoga.class_bookings(id) ON DELETE CASCADE;
alter table yoga.email_outbox add constraint email_outbox_payment_id_fkey FOREIGN KEY (payment_id) REFERENCES yoga.payments(id) ON DELETE CASCADE;
alter table yoga.email_outbox add constraint email_outbox_student_id_fkey FOREIGN KEY (student_id) REFERENCES yoga.students(id) ON DELETE CASCADE;
alter table yoga.email_outbox add constraint email_outbox_student_pass_id_fkey FOREIGN KEY (student_pass_id) REFERENCES yoga.student_passes(id) ON DELETE CASCADE;
alter table yoga.memberships add constraint memberships_product_id_fkey FOREIGN KEY (product_id) REFERENCES yoga.products(id) ON DELETE RESTRICT;
alter table yoga.memberships add constraint memberships_student_id_fkey FOREIGN KEY (student_id) REFERENCES yoga.students(id) ON DELETE RESTRICT;
alter table yoga.payments add constraint payments_coupon_id_fkey FOREIGN KEY (coupon_id) REFERENCES yoga.coupons(id) ON DELETE SET NULL;
alter table yoga.payments add constraint payments_membership_id_fkey FOREIGN KEY (membership_id) REFERENCES yoga.memberships(id) ON DELETE SET NULL;
alter table yoga.payments add constraint payments_product_id_fkey FOREIGN KEY (product_id) REFERENCES yoga.products(id) ON DELETE SET NULL;
alter table yoga.payments add constraint payments_student_id_fkey FOREIGN KEY (student_id) REFERENCES yoga.students(id) ON DELETE SET NULL;
alter table yoga.payments add constraint payments_student_pass_id_fkey FOREIGN KEY (student_pass_id) REFERENCES yoga.student_passes(id) ON DELETE SET NULL;
alter table yoga.student_passes add constraint student_passes_product_id_fkey FOREIGN KEY (product_id) REFERENCES yoga.products(id) ON DELETE RESTRICT;
alter table yoga.student_passes add constraint student_passes_student_id_fkey FOREIGN KEY (student_id) REFERENCES yoga.students(id) ON DELETE RESTRICT;
alter table yoga.students add constraint students_user_id_fkey FOREIGN KEY (user_id) REFERENCES auth.users(id) ON DELETE SET NULL;
alter table yoga.waitlist_entries add constraint waitlist_entries_session_id_fkey FOREIGN KEY (session_id) REFERENCES yoga.class_sessions(id) ON DELETE CASCADE;
alter table yoga.waitlist_entries add constraint waitlist_entries_student_id_fkey FOREIGN KEY (student_id) REFERENCES yoga.students(id) ON DELETE CASCADE;
alter table yoga.waiver_signatures add constraint waiver_signatures_student_id_fkey FOREIGN KEY (student_id) REFERENCES yoga.students(id) ON DELETE CASCADE;
alter table yoga.waiver_signatures add constraint waiver_signatures_waiver_id_fkey FOREIGN KEY (waiver_id) REFERENCES yoga.waivers(id) ON DELETE RESTRICT;
CREATE UNIQUE INDEX class_bookings_one_per_student ON yoga.class_bookings USING btree (session_id, student_id) WHERE (status = ANY (ARRAY['booked'::text, 'attended'::text]));
CREATE INDEX class_bookings_student_idx ON yoga.class_bookings USING btree (student_id);
CREATE INDEX class_sessions_starts_idx ON yoga.class_sessions USING btree (starts_at);
CREATE UNIQUE INDEX class_sessions_series_start_key ON yoga.class_sessions USING btree (series_id, starts_at) WHERE (series_id IS NOT NULL);
CREATE UNIQUE INDEX email_outbox_once_per_payment ON yoga.email_outbox USING btree (payment_id) WHERE (kind = 'receipt'::text);
CREATE UNIQUE INDEX email_outbox_once_per_booking ON yoga.email_outbox USING btree (booking_id) WHERE (kind = 'booking_confirmation'::text);
CREATE INDEX email_outbox_pending ON yoga.email_outbox USING btree (created_at) WHERE (status = 'pending'::text);
CREATE UNIQUE INDEX email_outbox_once_per_pass ON yoga.email_outbox USING btree (student_pass_id) WHERE (kind = 'pass_finished'::text);
CREATE UNIQUE INDEX email_outbox_once_free_offer ON yoga.email_outbox USING btree (student_id) WHERE (kind = 'free_class_offer'::text);
CREATE INDEX memberships_student_idx ON yoga.memberships USING btree (student_id);
CREATE INDEX student_passes_student_idx ON yoga.student_passes USING btree (student_id);
CREATE UNIQUE INDEX students_email_key ON yoga.students USING btree (lower(email)) WHERE (email IS NOT NULL);
CREATE UNIQUE INDEX waitlist_one_per_student ON yoga.waitlist_entries USING btree (session_id, student_id) WHERE (status = ANY (ARRAY['waiting'::text, 'offered'::text]));
CREATE UNIQUE INDEX waivers_one_current ON yoga.waivers USING btree (is_current) WHERE is_current;

create table yoga.checkout_holds (
  id uuid primary key default gen_random_uuid(),
  session_id uuid not null references yoga.class_sessions(id),
  student_id uuid not null references yoga.students(id),
  product_id uuid not null references yoga.products(id),
  expires_at timestamptz not null,
  stripe_session_id text unique,
  completed_at timestamptz
);
alter table yoga.checkout_holds enable row level security;
create index checkout_holds_session_expires_idx on yoga.checkout_holds(session_id, expires_at) where completed_at is null;
create unique index students_auth_account_idx on yoga.students(user_id) where user_id is not null;

revoke all on all tables in schema yoga from public, anon, authenticated;
grant select, insert, update, delete on all tables in schema yoga to service_role;

insert into yoga.locations(name,address) values ('Coorabell Hall','565 Coolamon Scenic Drive, Coorabell NSW 2479');
insert into yoga.teachers(name,email) values ('Selin Ebeci','yoga@selinebeci.com');
insert into yoga.class_styles(slug,name) values ('yoga','Hatha-Vinyasa Yoga Class');
insert into yoga.products(slug,name,description,kind,price_cents,credits,billing_interval,sort_order) values
 ('drop-in','Drop In','One Coorabell yoga class','drop_in',3000,1,null,10),
 ('one-class-weekly','One Class a Week','One Coorabell yoga class each week','membership',2000,1,'week',20),
 ('unlimited-weekly','Unlimited','Unlimited Coorabell yoga classes','membership',3000,null,'week',30);
