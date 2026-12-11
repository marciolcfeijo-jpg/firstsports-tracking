CREATE TABLE "OlistConnection" (
    "id" TEXT NOT NULL,
    "tokens" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    CONSTRAINT "OlistConnection_pkey" PRIMARY KEY ("id")
);

ALTER TABLE "OlistConnection" ENABLE ROW LEVEL SECURITY;
