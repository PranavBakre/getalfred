// Everything a person can do in WhatsApp, as data, and how Alfred does each one.
//
// Ported from the owner's own assistant (16 Dec 2026). His words there, after it could not send a person's ID card:
// "you should have the ability to do everything that I can do on WhatsApp, I keep finding new features that are not
// supported ... How do we solve this and any other feature of WhatsApp once and for all?" Until then an ability existed
// only once someone hit its absence. This list is the other way round: every WhatsApp feature (WhatsApp's own help
// centre, plus every call, message kind and chat change of Baileys 7.0.0-rc13, the library Alfred talks to WhatsApp
// through), each marked:
//   works  Alfred does it with no yes (looking things up; his own chat list)            route = the tool or lookup
//   yes    Alfred does it on his one yes to a send check (or at once, if he switched off "Ask before sending messages")
//   no     it can't be done from here; `why` says why in one line
// test/wa-features.test.ts fails when an entry has no working route, when a route has no entry, and when Baileys offers a
// call or message kind that is not on this list (so a Baileys update that brings a new WhatsApp feature is noticed).
//
// (Not src/lib/features.ts: that file is Alfred's parts, switched on and off.)
//
// Routes: "tool:<channel tool>", "check:<send_check field>", "action:<send_check action>", "read:<whatsapp_read what>".
// baileys: what the route uses: "fn:<socket call>", "send:<message kind>", "chat:<chat change>".

export type WaStatus = 'works' | 'yes' | 'no'
export type WaFeature = { id: string; group: string; what: string; status: WaStatus; route?: string; why?: string; baileys?: string[] }

const BUSINESS = 'a WhatsApp Business feature; Alfred runs on a personal account'
const PHONE_ONLY = 'kept on the phone only; WhatsApp does not let a linked device do it'

export const WA_FEATURES: WaFeature[] = [
  // ---- Messages ----
  { id: 'text', group: 'messages', what: 'send a message', status: 'yes', route: 'check:messages', baileys: ['send:text'] },
  { id: 'reply', group: 'messages', what: 'reply to one message (swipe-reply)', status: 'yes', route: 'check:reply_to', baileys: ['send:contextInfo'] },
  { id: 'mention', group: 'messages', what: 'mention people (@name) in a message', status: 'yes', route: 'check:mentions', baileys: ['send:mentions'] },
  { id: 'mention_all', group: 'messages', what: 'mention everyone in a group (@all)', status: 'yes', route: 'check:mentions', baileys: ['send:mentionAll'] },
  { id: 'photo', group: 'messages', what: 'send a photo', status: 'yes', route: 'check:file', baileys: ['send:image'] },
  { id: 'video', group: 'messages', what: 'send a video', status: 'yes', route: 'check:file', baileys: ['send:video'] },
  { id: 'gif', group: 'messages', what: 'send a GIF', status: 'yes', route: 'check:file', baileys: ['send:gifPlayback'] },
  { id: 'video_note', group: 'messages', what: 'send a round video note', status: 'yes', route: 'check:file', baileys: ['send:ptv'] },
  { id: 'audio', group: 'messages', what: 'send an audio file', status: 'yes', route: 'check:file', baileys: ['send:audio'] },
  { id: 'voice', group: 'messages', what: 'send a voice note', status: 'yes', route: 'check:file', baileys: ['send:ptt'] },
  { id: 'document', group: 'messages', what: 'send a document (PDF, sheet, any file)', status: 'yes', route: 'check:file', baileys: ['send:document'] },
  { id: 'sticker', group: 'messages', what: 'send a sticker', status: 'yes', route: 'check:file', baileys: ['send:sticker'] },
  { id: 'caption', group: 'messages', what: 'a caption on a photo, video or document', status: 'yes', route: 'check:file', baileys: ['send:caption'] },
  { id: 'several_files', group: 'messages', what: 'several files for one person in one go', status: 'yes', route: 'check:files' },
  { id: 'view_once', group: 'messages', what: 'a view-once photo, video or voice note', status: 'yes', route: 'check:file', baileys: ['send:viewOnce'] },
  { id: 'album', group: 'messages', what: 'several photos or videos grouped as one album', status: 'no', why: 'not built in Alfred yet: several photos go one after another, each as its own photo', baileys: ['send:album', 'send:albumParentKey'] },
  { id: 'forward', group: 'messages', what: 'forward a message, photo, voice note or file', status: 'yes', route: 'check:forward', baileys: ['send:forward'] },
  { id: 'contact_card', group: 'messages', what: 'share a contact card', status: 'yes', route: 'action:contact_card', baileys: ['send:contacts'] },
  { id: 'location', group: 'messages', what: 'share a location', status: 'yes', route: 'action:location', baileys: ['send:location'] },
  { id: 'live_location', group: 'messages', what: 'share live location', status: 'no', why: "a live location is the phone's GPS sent every few seconds; a linked device has no GPS and Baileys can't stream one" },
  { id: 'poll', group: 'messages', what: 'make a poll', status: 'yes', route: 'action:poll', baileys: ['send:poll'] },
  { id: 'event', group: 'messages', what: 'make an event (with a date, place or call)', status: 'yes', route: 'action:event', baileys: ['send:event'] },
  { id: 'group_invite_card', group: 'messages', what: "send a group's invite card", status: 'yes', route: 'action:group_invite_card', baileys: ['send:groupInvite', 'fn:groupInviteCode'] },
  { id: 'edit', group: 'messages', what: 'edit his own message (WhatsApp allows 15 minutes)', status: 'yes', route: 'action:edit', baileys: ['send:edit'] },
  { id: 'delete_everyone', group: 'messages', what: 'delete a message for everyone', status: 'yes', route: 'action:delete', baileys: ['send:delete'] },
  { id: 'delete_me', group: 'messages', what: 'delete a message for himself', status: 'yes', route: 'action:delete_for_me', baileys: ['chat:deleteForMe'] },
  { id: 'react', group: 'messages', what: 'react to a message', status: 'yes', route: 'check:react', baileys: ['send:react'] },
  { id: 'unreact', group: 'messages', what: 'take back a reaction', status: 'yes', route: 'action:unreact', baileys: ['send:react'] },
  { id: 'pin_message', group: 'messages', what: 'pin a message in a chat (24 hours, 7 or 30 days)', status: 'yes', route: 'action:pin_message', baileys: ['send:pin'] },
  { id: 'unpin_message', group: 'messages', what: 'unpin a message', status: 'yes', route: 'action:unpin_message', baileys: ['send:pin'] },
  { id: 'star', group: 'messages', what: 'star a message', status: 'yes', route: 'action:star', baileys: ['fn:star', 'chat:star'] },
  { id: 'unstar', group: 'messages', what: 'unstar a message', status: 'yes', route: 'action:unstar', baileys: ['fn:star', 'chat:star'] },
  { id: 'keep_in_chat', group: 'messages', what: 'keep a disappearing message in the chat', status: 'no', why: 'Baileys 7.0.0-rc13 has no call that sends it, so it would be an untested raw message' },
  { id: 'link_preview', group: 'messages', what: 'a preview card under a link', status: 'no', why: 'the sending app builds the card; Baileys needs the link-preview-js package, which Alfred does not carry', baileys: ['send:linkPreview'] },
  { id: 'share_number', group: 'messages', what: 'share his phone number with a business chat', status: 'yes', route: 'action:share_number', baileys: ['send:sharePhoneNumber'] },
  { id: 'request_number', group: 'messages', what: 'ask a chat for its phone number', status: 'yes', route: 'action:request_number', baileys: ['send:requestPhoneNumber'] },
  { id: 'button_reply', group: 'messages', what: "tap a business message's button or list", status: 'no', why: "the button's id is not kept in WhatsApp on the Mac's history, so a reply can't name it", baileys: ['send:buttonReply', 'send:listReply'] },
  { id: 'product_message', group: 'messages', what: 'send a product from a catalog', status: 'no', why: BUSINESS, baileys: ['send:product'] },
  { id: 'broadcast_list', group: 'messages', what: 'send to a broadcast list', status: 'no', why: 'a broadcast list is kept on the phone that made it; one check to several people does the same job (never in bulk to people who never wrote)' },
  { id: 'mark_read', group: 'messages', what: 'mark a chat read (blue ticks)', status: 'yes', route: 'check:read', baileys: ['fn:readMessages', 'chat:markRead'] },
  { id: 'mark_unread', group: 'messages', what: 'mark a chat unread', status: 'yes', route: 'action:mark_unread', baileys: ['chat:markRead'] },
  { id: 'disappearing', group: 'messages', what: 'turn disappearing messages on or off in a chat', status: 'yes', route: 'action:disappearing', baileys: ['send:disappearingMessagesInChat', 'fn:groupToggleEphemeral'] },
  { id: 'default_disappearing', group: 'messages', what: 'disappearing messages for every new chat', status: 'yes', route: 'action:default_disappearing', baileys: ['fn:updateDefaultDisappearingMode'] },
  { id: 'disappearing_read', group: 'messages', what: "see someone's disappearing-messages timer", status: 'works', route: 'read:disappearing', baileys: ['fn:fetchDisappearingDuration'] },
  { id: 'limit_sharing', group: 'messages', what: 'advanced chat privacy (stop saving and exporting)', status: 'yes', route: 'action:limit_sharing', baileys: ['send:limitSharing'] },

  // ---- Chats ----
  { id: 'list_chats', group: 'chats', what: 'list and find chats', status: 'works', route: 'tool:list_chats', baileys: ['fn:groupFetchAllParticipating'] },
  { id: 'read_chat', group: 'chats', what: 'read a chat (any date)', status: 'works', route: 'tool:read_chat' },
  { id: 'search', group: 'chats', what: 'search messages', status: 'works', route: 'tool:search_messages' },
  { id: 'waiting', group: 'chats', what: 'what is waiting on him', status: 'works', route: 'tool:waiting_on_me' },
  { id: 'get_media', group: 'chats', what: 'open a photo, video, voice note or file from a chat', status: 'works', route: 'tool:get_media' },
  { id: 'export_chat', group: 'chats', what: 'export a chat', status: 'works', route: 'tool:read_chat' },
  // his own chat list: Alfred does these at once (only his list changes, nobody is told), as it always has
  { id: 'archive', group: 'chats', what: 'archive or unarchive a chat', status: 'works', route: 'tool:tidy_chats', baileys: ['chat:archive'] },
  { id: 'mute', group: 'chats', what: 'mute or unmute a chat (8 hours, a week, always)', status: 'works', route: 'tool:tidy_chats', baileys: ['chat:mute'] },
  { id: 'pin_chat', group: 'chats', what: 'pin or unpin a chat', status: 'works', route: 'tool:tidy_chats', baileys: ['chat:pin'] },
  { id: 'clear_chat', group: 'chats', what: 'clear a chat', status: 'yes', route: 'action:clear_chat', baileys: ['chat:clear'] },
  { id: 'delete_chat', group: 'chats', what: 'delete a chat', status: 'yes', route: 'action:delete_chat', baileys: ['chat:delete'] },
  { id: 'labels', group: 'chats', what: 'labels on chats and messages', status: 'no', why: BUSINESS, baileys: ['fn:addLabel', 'fn:addChatLabel', 'fn:removeChatLabel', 'fn:addMessageLabel', 'fn:removeMessageLabel', 'chat:addLabel', 'chat:addChatLabel', 'chat:removeChatLabel', 'chat:addMessageLabel', 'chat:removeMessageLabel'] },
  { id: 'quick_replies', group: 'chats', what: 'quick replies', status: 'no', why: BUSINESS, baileys: ['fn:addOrEditQuickReply', 'fn:removeQuickReply', 'chat:quickReply'] },
  { id: 'chat_lock', group: 'chats', what: 'lock a chat', status: 'no', why: PHONE_ONLY },
  { id: 'wallpaper', group: 'chats', what: 'chat wallpaper and theme', status: 'no', why: PHONE_ONLY },
  { id: 'backup', group: 'chats', what: 'chat backup', status: 'no', why: PHONE_ONLY },
  { id: 'reachout_limit', group: 'chats', what: 'whether WhatsApp is limiting him messaging new people', status: 'works', route: 'read:reachout_limit', baileys: ['fn:fetchAccountReachoutTimelock', 'fn:fetchNewChatMessageCap'] },

  // ---- People ----
  { id: 'new_number', group: 'people', what: 'message a phone number he has no chat with', status: 'no', why: 'not built in Alfred yet: it writes to people he already has a chat with on this Mac', baileys: ['fn:onWhatsApp'] },
  { id: 'save_contact', group: 'people', what: 'save or rename a contact on his phone', status: 'yes', route: 'action:save_contact', baileys: ['fn:addOrEditContact', 'chat:contact'] },
  { id: 'remove_contact', group: 'people', what: 'remove a contact from his phone', status: 'yes', route: 'action:remove_contact', baileys: ['fn:removeContact'] },
  { id: 'block', group: 'people', what: 'block someone', status: 'yes', route: 'action:block', baileys: ['fn:updateBlockStatus'] },
  { id: 'unblock', group: 'people', what: 'unblock someone', status: 'yes', route: 'action:unblock', baileys: ['fn:updateBlockStatus'] },
  { id: 'blocked_list', group: 'people', what: 'who he has blocked', status: 'works', route: 'read:blocked', baileys: ['fn:fetchBlocklist'] },
  { id: 'report', group: 'people', what: 'report a contact or group', status: 'no', why: 'Baileys has no report call; WhatsApp takes reports from the phone app' },
  { id: 'about', group: 'people', what: "read someone's about line", status: 'works', route: 'read:about', baileys: ['fn:fetchStatus'] },
  { id: 'profile_photo_read', group: 'people', what: "see someone's (or a group's) profile photo", status: 'works', route: 'read:profile_photo', baileys: ['fn:profilePictureUrl'] },
  { id: 'business_profile', group: 'people', what: "read a business's profile", status: 'works', route: 'read:business_profile', baileys: ['fn:getBusinessProfile'] },
  { id: 'catalog', group: 'people', what: "browse a business's catalog", status: 'works', route: 'read:catalog', baileys: ['fn:getCatalog', 'fn:getCollections'] },
  { id: 'order', group: 'people', what: 'see an order sent in a chat', status: 'no', why: "an order's id and token come inside the order message, which the Mac's history does not keep", baileys: ['fn:getOrderDetails'] },

  // ---- Status ----
  { id: 'status_post', group: 'status', what: 'post a status (words, photo or video)', status: 'yes', route: 'action:status' },
  { id: 'status_read', group: 'status', what: 'see the statuses people post', status: 'works', route: 'read:statuses' },
  { id: 'status_reply', group: 'status', what: "reply to someone's status", status: 'yes', route: 'action:status_reply' },
  { id: 'status_delete', group: 'status', what: 'delete a status posted from Alfred', status: 'yes', route: 'action:delete_status' },
  { id: 'status_delete_phone', group: 'status', what: 'delete a status posted from his phone', status: 'no', why: 'it must reach everyone who got it, a list kept only on the phone that posted it' },
  { id: 'status_react', group: 'status', what: "react to someone's status", status: 'no', why: 'the status reaction is not sent by Baileys 7.0.0-rc13; a reply to the status works' },
  { id: 'status_mute', group: 'status', what: "mute someone's status", status: 'no', why: PHONE_ONLY },
  { id: 'status_privacy', group: 'status', what: 'who sees his status', status: 'yes', route: 'action:privacy', baileys: ['fn:updateStatusPrivacy'] },

  // ---- His profile ----
  { id: 'profile_name', group: 'profile', what: 'change his name', status: 'yes', route: 'action:profile_name', baileys: ['fn:updateProfileName', 'chat:pushNameSetting'] },
  { id: 'profile_about', group: 'profile', what: 'change his about line', status: 'yes', route: 'action:profile_about', baileys: ['fn:updateProfileStatus'] },
  { id: 'profile_photo', group: 'profile', what: 'change his profile photo', status: 'yes', route: 'action:profile_photo', baileys: ['fn:updateProfilePicture'] },
  { id: 'remove_profile_photo', group: 'profile', what: 'remove his profile photo', status: 'yes', route: 'action:remove_profile_photo', baileys: ['fn:removeProfilePicture'] },
  { id: 'business_edit', group: 'profile', what: 'edit a business profile, cover photo or catalog', status: 'no', why: BUSINESS, baileys: ['fn:updateBussinesProfile', 'fn:updateCoverPhoto', 'fn:removeCoverPhoto', 'fn:productCreate', 'fn:productUpdate', 'fn:productDelete'] },
  { id: 'username', group: 'profile', what: 'a WhatsApp username', status: 'no', why: 'Baileys 7.0.0-rc13 has no call for usernames' },

  // ---- Privacy ----
  { id: 'privacy_read', group: 'privacy', what: 'see his privacy settings', status: 'works', route: 'read:privacy', baileys: ['fn:fetchPrivacySettings'] },
  { id: 'privacy_last_seen', group: 'privacy', what: 'who sees his last seen', status: 'yes', route: 'action:privacy', baileys: ['fn:updateLastSeenPrivacy'] },
  { id: 'privacy_online', group: 'privacy', what: 'who sees when he is online', status: 'yes', route: 'action:privacy', baileys: ['fn:updateOnlinePrivacy'] },
  { id: 'privacy_photo', group: 'privacy', what: 'who sees his profile photo', status: 'yes', route: 'action:privacy', baileys: ['fn:updateProfilePicturePrivacy'] },
  { id: 'privacy_read_receipts', group: 'privacy', what: 'read receipts on or off', status: 'yes', route: 'action:privacy', baileys: ['fn:updateReadReceiptsPrivacy'] },
  { id: 'privacy_groups', group: 'privacy', what: 'who can add him to groups', status: 'yes', route: 'action:privacy', baileys: ['fn:updateGroupsAddPrivacy'] },
  { id: 'privacy_calls', group: 'privacy', what: 'silence calls from unknown numbers', status: 'yes', route: 'action:privacy', baileys: ['fn:updateCallPrivacy'] },
  { id: 'privacy_messages', group: 'privacy', what: 'who can message him', status: 'yes', route: 'action:privacy', baileys: ['fn:updateMessagesPrivacy'] },
  { id: 'privacy_link_previews', group: 'privacy', what: 'turn link previews off', status: 'yes', route: 'action:privacy', baileys: ['fn:updateDisableLinkPreviewsPrivacy', 'chat:disableLinkPreviews'] },
  { id: 'account_security', group: 'privacy', what: 'two-step verification, passkeys, account email', status: 'no', why: PHONE_ONLY },
  { id: 'linked_devices', group: 'privacy', what: 'manage linked devices or log out', status: 'no', why: "done from the phone; logging out from here would cut Alfred's own link", baileys: ['fn:logout'] },

  // ---- Groups (Alfred's group intro and group admin, and the rest as actions) ----
  { id: 'group_create', group: 'groups', what: 'make a group', status: 'yes', route: 'check:group', baileys: ['fn:groupCreate'] },
  { id: 'group_members', group: 'groups', what: 'add or remove people', status: 'yes', route: 'check:members', baileys: ['fn:groupParticipantsUpdate'] },
  { id: 'group_admins', group: 'groups', what: 'make or remove admins', status: 'yes', route: 'check:admins', baileys: ['fn:groupParticipantsUpdate'] },
  { id: 'group_rename', group: 'groups', what: 'rename a group', status: 'yes', route: 'check:rename', baileys: ['fn:groupUpdateSubject'] },
  { id: 'group_description', group: 'groups', what: "change a group's description", status: 'yes', route: 'check:description', baileys: ['fn:groupUpdateDescription'] },
  { id: 'group_leave', group: 'groups', what: 'leave a group', status: 'yes', route: 'check:leave', baileys: ['fn:groupLeave'] },
  { id: 'group_info', group: 'groups', what: "a group's members, admins and settings", status: 'works', route: 'read:group_info', baileys: ['fn:groupMetadata'] },
  { id: 'group_invite_link', group: 'groups', what: "a group's invite link", status: 'works', route: 'tool:group_invite_link', baileys: ['fn:groupInviteCode'] },
  { id: 'group_revoke_link', group: 'groups', what: "reset a group's invite link", status: 'yes', route: 'action:revoke_invite', baileys: ['fn:groupRevokeInvite'] },
  { id: 'group_join', group: 'groups', what: 'join a group by its invite link', status: 'yes', route: 'action:join_group', baileys: ['fn:groupAcceptInvite'] },
  { id: 'group_invite_card_join', group: 'groups', what: 'join a group from an invite card someone sent', status: 'no', why: "the card's code is inside the message, which the Mac's history does not keep whole; joining by its link works", baileys: ['fn:groupAcceptInviteV4', 'fn:communityAcceptInviteV4'] },
  { id: 'group_invite_card_revoke', group: 'groups', what: 'cancel an invite card he sent someone', status: 'no', why: 'it needs the card as sent, which is not kept; resetting the group link stops every invite', baileys: ['fn:groupRevokeInviteV4', 'fn:communityRevokeInviteV4'] },
  { id: 'group_invite_info', group: 'groups', what: 'see what group an invite link is for', status: 'works', route: 'read:invite_info', baileys: ['fn:groupGetInviteInfo'] },
  { id: 'group_settings', group: 'groups', what: 'who can send, edit info or add members; approve new members', status: 'yes', route: 'action:group_settings', baileys: ['fn:groupSettingUpdate', 'fn:groupMemberAddMode', 'fn:groupJoinApprovalMode'] },
  { id: 'group_requests_read', group: 'groups', what: 'see requests to join a group', status: 'works', route: 'read:join_requests', baileys: ['fn:groupRequestParticipantsList'] },
  { id: 'group_requests', group: 'groups', what: 'approve or reject requests to join', status: 'yes', route: 'action:join_requests', baileys: ['fn:groupRequestParticipantsUpdate'] },
  { id: 'group_photo', group: 'groups', what: "change or remove a group's photo", status: 'yes', route: 'action:group_photo', baileys: ['fn:updateProfilePicture', 'fn:removeProfilePicture'] },
  { id: 'group_member_tag', group: 'groups', what: 'his member tag in a group', status: 'yes', route: 'action:member_tag', baileys: ['fn:updateMemberLabel'] },

  // ---- Communities ----
  { id: 'community_list', group: 'communities', what: 'list his communities', status: 'works', route: 'read:communities', baileys: ['fn:communityFetchAllParticipating'] },
  { id: 'community_info', group: 'communities', what: "a community's info and groups", status: 'works', route: 'read:community', baileys: ['fn:communityMetadata', 'fn:communityFetchLinkedGroups'] },
  { id: 'community_create', group: 'communities', what: 'make a community', status: 'yes', route: 'action:community_create', baileys: ['fn:communityCreate'] },
  { id: 'community_create_group', group: 'communities', what: 'make a group inside a community', status: 'yes', route: 'action:community_create_group', baileys: ['fn:communityCreateGroup'] },
  { id: 'community_link', group: 'communities', what: 'add or remove a group from a community', status: 'yes', route: 'action:community_link', baileys: ['fn:communityLinkGroup', 'fn:communityUnlinkGroup'] },
  { id: 'community_edit', group: 'communities', what: 'rename a community, change its description', status: 'yes', route: 'action:community_edit', baileys: ['fn:communityUpdateSubject', 'fn:communityUpdateDescription'] },
  { id: 'community_members', group: 'communities', what: 'add, remove, promote or demote community members', status: 'yes', route: 'action:community_members', baileys: ['fn:communityParticipantsUpdate'] },
  { id: 'community_settings', group: 'communities', what: 'community settings and disappearing messages', status: 'yes', route: 'action:community_settings', baileys: ['fn:communitySettingUpdate', 'fn:communityMemberAddMode', 'fn:communityJoinApprovalMode', 'fn:communityToggleEphemeral'] },
  { id: 'community_invite', group: 'communities', what: "reset a community's invite link (whatsapp_read community gives it)", status: 'yes', route: 'action:community_invite', baileys: ['fn:communityInviteCode', 'fn:communityRevokeInvite'] },
  { id: 'community_join', group: 'communities', what: 'join a community by its link', status: 'yes', route: 'action:community_join', baileys: ['fn:communityAcceptInvite'] },
  { id: 'community_invite_info', group: 'communities', what: 'see what community a link is for', status: 'works', route: 'read:community_invite_info', baileys: ['fn:communityGetInviteInfo'] },
  { id: 'community_requests_read', group: 'communities', what: 'see requests to join a community', status: 'works', route: 'read:community_requests', baileys: ['fn:communityRequestParticipantsList'] },
  { id: 'community_requests', group: 'communities', what: 'approve or reject requests to join a community', status: 'yes', route: 'action:community_requests', baileys: ['fn:communityRequestParticipantsUpdate'] },
  { id: 'community_leave', group: 'communities', what: 'leave a community', status: 'yes', route: 'action:community_leave', baileys: ['fn:communityLeave'] },

  // ---- Channels ----
  { id: 'channel_info', group: 'channels', what: "a channel's info (by its link)", status: 'works', route: 'read:channel', baileys: ['fn:newsletterMetadata'] },
  { id: 'channel_posts', group: 'channels', what: "read a channel's posts", status: 'works', route: 'read:channel_posts', baileys: ['fn:newsletterFetchMessages'] },
  { id: 'channel_follow', group: 'channels', what: 'follow or unfollow a channel', status: 'yes', route: 'action:channel_follow', baileys: ['fn:newsletterFollow', 'fn:newsletterUnfollow'] },
  { id: 'channel_mute', group: 'channels', what: 'mute or unmute a channel', status: 'yes', route: 'action:channel_mute', baileys: ['fn:newsletterMute', 'fn:newsletterUnmute'] },
  { id: 'channel_react', group: 'channels', what: "react to a channel's post", status: 'yes', route: 'action:channel_react', baileys: ['fn:newsletterReactMessage'] },
  { id: 'channel_create', group: 'channels', what: 'make a channel', status: 'yes', route: 'action:channel_create', baileys: ['fn:newsletterCreate'] },
  { id: 'channel_edit', group: 'channels', what: 'rename his channel, change its description or photo', status: 'yes', route: 'action:channel_edit', baileys: ['fn:newsletterUpdateName', 'fn:newsletterUpdateDescription', 'fn:newsletterUpdatePicture', 'fn:newsletterRemovePicture', 'fn:newsletterUpdate'] },
  { id: 'channel_post', group: 'channels', what: 'post in his channel', status: 'yes', route: 'action:channel_post' },
  { id: 'channel_admins', group: 'channels', what: "his channel's followers and admins", status: 'works', route: 'read:channel_stats', baileys: ['fn:newsletterSubscribers', 'fn:newsletterAdminCount'] },
  { id: 'channel_owner', group: 'channels', what: 'hand his channel to another admin, or demote one', status: 'yes', route: 'action:channel_admin', baileys: ['fn:newsletterChangeOwner', 'fn:newsletterDemote'] },
  { id: 'channel_delete', group: 'channels', what: 'delete his channel', status: 'yes', route: 'action:channel_delete', baileys: ['fn:newsletterDelete'] },

  // ---- Calls ----
  { id: 'call', group: 'calls', what: 'make a voice or video call', status: 'no', why: "Baileys can't carry a call's sound or picture; calls need the WhatsApp app" },
  { id: 'call_link', group: 'calls', what: 'make a call link (now or for an event)', status: 'yes', route: 'action:call_link', baileys: ['fn:createCallLink'] },
  { id: 'call_decline', group: 'calls', what: 'decline an incoming call', status: 'no', why: 'a call rings for under a minute, less than an ask and his yes take', baileys: ['fn:rejectCall'] },
  { id: 'call_history', group: 'calls', what: 'see call history', status: 'no', why: "WhatsApp keeps calls in a separate file on the Mac that the history reader doesn't open" },

  // ---- Money and the rest ----
  { id: 'payments', group: 'money', what: 'send or ask for money (WhatsApp Pay)', status: 'no', why: 'payments need the phone app and his UPI PIN' },
  { id: 'meta_ai', group: 'other', what: 'chat with Meta AI or other AI bots inside WhatsApp', status: 'no', why: 'his messages to AI bots are kept out of Alfred on purpose (0.9.1), and the bots answer on his phone', baileys: ['fn:getBotListV2'] },
  { id: 'settings', group: 'other', what: 'notifications, storage, language settings', status: 'no', why: PHONE_ONLY },
]

/**
 * Baileys calls and message kinds that are plumbing, not something a person does (connection, encryption, receipts the
 * bridge sends itself, the generic send and change calls whose kinds are listed one by one above).
 */
export const BAILEYS_PLUMBING = new Set([
  'fn:appPatch', 'fn:appStatePatchMutex', 'fn:assertSessions', 'fn:authState', 'fn:cleanDirtyBits', 'fn:createParticipantNodes', 'fn:devicesMutex',
  'fn:digestKeyBundle', 'fn:end', 'fn:ev', 'fn:executeUSyncQuery', 'fn:generateMessageTag', 'fn:getMediaHost', 'fn:getUSyncDevices', 'fn:issuePrivacyTokens',
  'fn:logger', 'fn:messageMutex', 'fn:messageRetryManager', 'fn:notificationMutex', 'fn:onUnexpectedError', 'fn:placeholderResendCache', 'fn:presenceSubscribe',
  'fn:query', 'fn:receiptMutex', 'fn:refreshMediaConn', 'fn:registerSocketEndHandler', 'fn:relayMessage', 'fn:requestPairingCode', 'fn:requestPlaceholderResend',
  'fn:resyncAppState', 'fn:rotateSignedPreKey', 'fn:sendMessageAck', 'fn:sendNode', 'fn:sendPeerDataOperationMessage', 'fn:sendPresenceUpdate', 'fn:sendRawMessage',
  'fn:sendReceipt', 'fn:sendReceipts', 'fn:sendRetryRequest', 'fn:sendUnifiedSession', 'fn:sendWAMBuffer', 'fn:serverProps', 'fn:signalRepository', 'fn:type',
  'fn:updateMediaMessage', 'fn:updateServerTimeOffset', 'fn:uploadPreKeys', 'fn:uploadPreKeysToServerIfRequired', 'fn:upsertMessage', 'fn:user', 'fn:userDevicesCache',
  'fn:waitForConnectionUpdate', 'fn:waitForMessage', 'fn:waitForSocketOpen', 'fn:wamBuffer', 'fn:waUploadToServer', 'fn:ws', 'fn:fetchMessageHistory',
  'fn:subscribeNewsletterUpdates', 'fn:chatModify', 'fn:sendMessage',
  // parts of a message kind, not kinds of their own
  'send:mimetype', 'send:type', 'chat:lastMessages', 'send:jpegThumbnail', 'send:seconds', 'send:isAnimated', 'send:fileName', 'send:time',
  'send:businessOwnerJid', 'send:body', 'send:footer', 'send:force',
])

export const waCounts = () => ({ works: WA_FEATURES.filter(f => f.status === 'works').length, yes: WA_FEATURES.filter(f => f.status === 'yes').length, no: WA_FEATURES.filter(f => f.status === 'no').length })
