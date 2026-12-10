import type { RpcRegistry } from "../router.ts";
import { accessKeysModule } from "./accessKeys.ts";
import { authModule } from "./auth.ts";
import { commentsModule } from "./comments.ts";
import { agentGrantsModule, docOpsDataModule, roomsModule, thumbnailWorkModule, uploadsNodeModule } from "./compat.ts";
import { docOpsModule } from "./docOps.ts";
import { favoritesModule } from "./favorites.ts";
import { filesModule } from "./files.ts";
import { foldersModule } from "./folders.ts";
import { fontsModule } from "./fonts.ts";
import { guestsModule } from "./guests.ts";
import { iconsModule } from "./icons.ts";
import { invitesModule } from "./invites.ts";
import { librariesModule } from "./libraries.ts";
import { mcpModule } from "./mcp.ts";
import { membersModule } from "./members.ts";
import { onboardingModule } from "./onboarding.ts";
import { organisationsModule } from "./organisations.ts";
import { projectImagesModule } from "./projectImages.ts";
import { sharingModule } from "./sharing.ts";
import { teamsModule } from "./teams.ts";
import { transfersModule } from "./transfers.ts";
import { versionsModule } from "./versions.ts";
import { workspacesModule } from "./workspaces.ts";

export const rpcModules: RpcRegistry = {
  auth: authModule,
  teams: teamsModule,
  members: membersModule,
  workspaces: workspacesModule,
  folders: foldersModule,
  files: filesModule,
  favorites: favoritesModule,
  sharing: sharingModule,
  comments: commentsModule,
  versions: versionsModule,
  icons: iconsModule,
  accessKeys: accessKeysModule,
  fonts: fontsModule,
  libraries: librariesModule,
  projectImages: projectImagesModule,
  invites: invitesModule,
  guests: guestsModule,
  organisations: organisationsModule,
  transfers: transfersModule,
  docOps: docOpsModule,
  docOpsData: docOpsDataModule,
  mcp: mcpModule,
  onboarding: onboardingModule,
  agentGrants: agentGrantsModule,
  thumbnailWork: thumbnailWorkModule,
  rooms: roomsModule,
  uploadsNode: uploadsNodeModule,
};
