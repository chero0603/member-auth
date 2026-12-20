-- scripts/generate-migration.mjs で生成
create table "auditLog" ("id" text not null primary key, "actorId" text not null, "action" text not null, "targetId" text not null, "createdAt" date not null);

create index "auditLog_createdAt_idx" on "auditLog" ("createdAt");

create table "adminUser" ("id" text not null primary key, "name" text not null, "email" text not null unique, "emailVerified" integer not null, "image" text, "createdAt" date not null, "updatedAt" date not null, "inviteExpiresAt" date, "disabledAt" date, "joinedBefore" integer not null);

create table "adminSession" ("id" text not null primary key, "expiresAt" date not null, "token" text not null unique, "createdAt" date not null, "updatedAt" date not null, "ipAddress" text, "userAgent" text, "userId" text not null references "adminUser" ("id") on delete cascade, "passkeyId" text references "adminPasskey" ("id") on delete cascade);

create table "adminAccount" ("id" text not null primary key, "accountId" text not null, "providerId" text not null, "userId" text not null references "adminUser" ("id") on delete cascade, "accessToken" text, "refreshToken" text, "idToken" text, "accessTokenExpiresAt" date, "refreshTokenExpiresAt" date, "scope" text, "password" text, "createdAt" date not null, "updatedAt" date not null);

create table "adminVerification" ("id" text not null primary key, "identifier" text not null, "value" text not null, "expiresAt" date not null, "createdAt" date not null, "updatedAt" date not null);

create table "adminPasskey" ("id" text not null primary key, "name" text, "publicKey" text not null, "userId" text not null unique references "adminUser" ("id") on delete cascade, "credentialID" text not null, "counter" integer not null, "deviceType" text not null, "backedUp" integer not null, "transports" text, "createdAt" date, "aaguid" text);

create index "adminSession_userId_idx" on "adminSession" ("userId");

create index "adminAccount_userId_idx" on "adminAccount" ("userId");

create index "adminVerification_identifier_idx" on "adminVerification" ("identifier");

create index "adminPasskey_credentialID_idx" on "adminPasskey" ("credentialID");
