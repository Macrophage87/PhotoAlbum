import { db } from "@/lib/db";

/** Empty every table in dependency order so tests can start from nothing. */
export async function resetTestDb(): Promise<void> {
  await db.visitorNote.deleteMany();
  await db.privatePlace.deleteMany();
  await db.leaveRequest.deleteMany();
  await db.song.deleteMany();
  await db.forgetLeftover.deleteMany();
  await db.forgottenName.deleteMany();
  await db.visit.deleteMany();
  await db.memberVisitDay.deleteMany();
  await db.visitSalt.deleteMany();
  await db.mediaSimilarity.deleteMany();
  await db.animalDetection.deleteMany();
  await db.takeoutImport.deleteMany();
  await db.googleAccount.deleteMany();
  await db.face.deleteMany();
  await db.faceCluster.deleteMany();
  await db.person.deleteMany();
  await db.mediaAnnotationRaw.deleteMany();
  await db.annotationBatch.deleteMany();
  await db.appSetting.deleteMany();
  await db.collectionItem.deleteMany();
  await db.collection.deleteMany();
  await db.photoLink.deleteMany();
  await db.photo.deleteMany();
  await db.activity.deleteMany();
  await db.trackStats.deleteMany();
  await db.track.deleteMany();
  await db.trip.deleteMany();
  await db.session.deleteMany();
  await db.deviceToken.deleteMany();
  await db.phoneLink.deleteMany();
  await db.magicLinkToken.deleteMany();
  await db.signInCodeFailure.deleteMany();
  await db.invite.deleteMany();
  await db.user.deleteMany();
}
