-- A member's request to leave the album, and whether what they added stays or goes. A new, empty table.
CREATE TABLE "LeaveRequest" (
    "userId" TEXT NOT NULL,
    "keepUploads" BOOLEAN NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    CONSTRAINT "LeaveRequest_pkey" PRIMARY KEY ("userId")
);
