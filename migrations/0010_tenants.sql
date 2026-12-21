-- scripts/generate-migration.mjs で生成
create table "staffUser" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "image" text, "createdAt" date not null, "updatedAt" date not null);

create table "staffSession" ("id" text not null primary key, "expiresAt" date not null, "token" text not null unique, "createdAt" date not null, "updatedAt" date not null, "ipAddress" text, "userAgent" text, "userId" text not null references "staffUser" ("id") on delete cascade, "activeOrganizationId" text);

create table "staffAccount" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "staffUser" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" date, "refreshTokenExpiresAt" date, "scope" text, "password" text, "createdAt" date not null, "updatedAt" date not null);

create table "staffVerification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" date not null, "createdAt" date not null, "updatedAt" date not null);

create table "staffPasskey" ("id" text not null primary key, "name" text, "publicKey" text not null, "userId" text not null references "staffUser" ("id") on delete cascade, "credentialID" text not null, "counter" integer not null, "deviceType" text not null, "backedUp" integer not null, "transports" text, "createdAt" date, "aaguid" text);

create table "tenant" ("id" text not null primary key, "name" text not null, "slug" text not null unique, "logo" text, "createdAt" date not null, "metadata" text, "disabledAt" date);

create table "tenantMember" ("id" text not null primary key, "organizationId" text not null references "tenant" ("id") on delete cascade, "userId" text not null references "staffUser" ("id") on delete cascade, "role" text not null, "createdAt" date not null);

create table "tenantInvitation" ("id" text not null primary key, "organizationId" text not null references "tenant" ("id") on delete cascade, "email" text not null, "role" text, "status" text not null, "expiresAt" date not null, "createdAt" date not null, "inviterId" text references "staffUser" ("id") on delete set null);

create index "staffSession_userId_idx" on "staffSession" ("userId");

create index "staffAccount_userId_idx" on "staffAccount" ("userId");

create index "staffVerification_identifier_idx" on "staffVerification" ("identifier");

create index "staffPasskey_userId_idx" on "staffPasskey" ("userId");

create index "staffPasskey_credentialID_idx" on "staffPasskey" ("credentialID");

create index "tenantMember_organizationId_idx" on "tenantMember" ("organizationId");

create index "tenantMember_userId_idx" on "tenantMember" ("userId");

create index "tenantInvitation_organizationId_idx" on "tenantInvitation" ("organizationId");

create index "tenantInvitation_email_idx" on "tenantInvitation" ("email");
