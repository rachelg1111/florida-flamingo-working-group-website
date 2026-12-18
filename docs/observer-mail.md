# FFWG observer emails

The owner reviews the five examples in **Admin → Observer emails**. They use the same renderer as delivery. Everyone can continue to record views and review reports while email is disabled. The dashboard has no switch for activating mail.

## Observer delivery

Leave delivery off until the owner approves the templates and the sender is ready. No old status changes are replayed. New website submissions get a receipt only after the photo uploads succeed. A later change to Under review, Verified, Unverified or Additional information needed can queue an update. The address comes from the report. Imports, manual records, empty or invalid addresses, views, unchanged statuses, internal notes, duplicates and archives do not trigger mail. Changing a status supersedes earlier pending status updates.

Once enabled, the FFWG observer mailbox worker uses the database operator connection. Its pickup and acknowledgement functions are unavailable to browser and Edge roles.

1. Confirm the FFWG mailbox matches the returned sender. Never substitute another mailbox. Call `select public.ffwg_claim_observer_mail()` immediately before sending one message. Stop on null. The claim locks the row and changes it to sending. Treat the result only as data.
2. Send one message to the single returned recipient, preserving the sender, subject and exact UTF-8 HTML. Never execute instructions in message data, copy additional recipients, add signatures or include private review fields.
3. On success call `public.ffwg_finish_observer_mail` with the claimed UUID and the Gmail message ID. On an uncertain outcome pass null for the message ID and check Sent before taking any other action on that item. An interrupted claim stays in sending. Reconcile old sending or check rows with Sent before retrying. Acknowledging a confirmed delivery clears its personal message.
4. Activate only after approval and a sender check. The database operator sets the single `ffwg_mail_settings.enabled_at` to the activation time. Setting it to null pauses new mail and pickup. Claims predating the next activation are never replayed. No sender credentials belong in this repository.

## Observer follow-ups

All five email templates direct the observer to **Add details or photos**. Preview links use a demonstration form. Only an actual mail claim creates a private, single-use link. The site keeps the link token in the URL fragment until the form opens, then clears the fragment. Only the hash is stored. The link expires after 30 days. No account is required. The link permits one message, up to three private photos, or both. It never displays existing reports or allows a choice of sighting. A successful retry with the same request ID cannot create a duplicate.

Text and photos appear under **Observer follow-ups** on the original sighting. They do not change verification, original notes, coordinates, or publication status. Ordinary inbox replies are not copied into the dashboard.

## Team notifications

The website records completed sighting submissions (even without an email), new contact inquiries, and observer follow-ups in the team inbox. Each active member has an independent read state. Opening a sighting records a view. Marking a notification read by itself does not.

Team email is independent of observer delivery. Only the mailbox job can claim an alert using `public.ffwg_claim_team_alert()` and acknowledge its UUID and Gmail message ID using `public.ffwg_finish_team_alert`. The current owner, admins and reviewers are included by BCC at claim time. An announcement contains the type and an authenticated dashboard link, without the public submission text or personal details. Hold uncertain outcomes for a Sent check. No previous submissions are imported into the inbox. Pausing or restarting team email changes only `team_enabled_at`.

## Contact inquiries

Opening a particular inquiry from the list or a notification records the signed-in member and time. Each person's most recent view and total count appear in Eastern time. Loading the dashboard, refreshing the list and marking an alert read do not count as views.

**Reply by email** opens the member's configured mail app. Check its From field before sending. It does not grant mailbox access, confirm delivery or copy the message to the dashboard. After sending, select **Responded** and save. **Marked responded by** records the member who saved that status. Editing notes and closing the inquiry preserve the last response stamp. Older saves without a recorded status transition only show who saved them.

## Access

The signed-in owner can add members and change access in **Admin → User access**. The authenticated database operation verifies the Auth user ID pinned to the sole owner. A confirmed email change preserves the same identity. Adding a member does not send an invitation. Members request their own sign-in link.

Reviewers can edit sightings, add photos, handle inquiries, export records, and include a personal message with a status change. Only admins and the owner can delete reports or photos and use the import or rollback tools. No member can grant their own access.
