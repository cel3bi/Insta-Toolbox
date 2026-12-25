# DM Unsend and the Mutual Checker in the app

Both are tabs in the Insta Toolbox app for Windows and macOS. The Tampermonkey toolbox has its own versions, unchanged.

## DM Unsend

1. Open **DM Unsend** and pick chats. The most recent are on top. A chat that isn't listed: open it in the **Instagram** tab, then choose **Add the chat open in the Instagram tab**.
2. Choose what to remove: all your messages, the newest or oldest few, or only your reactions.
3. Choose **Continue**, read what it will do, and confirm.

The app then opens each chat in its Instagram tab and unsends your messages, one or two seconds apart. You can use the other tabs meanwhile; **Stop** finishes the current message and ends the run.

- **It can't be undone.** An unsent message disappears for everyone in the chat.
- **Opening a chat marks it as read.**
- **Only verified removals count.** The engine is the Tampermonkey toolbox's own. If Instagram doesn't confirm a removal, that chat is marked for a look and the next one starts.
- **The right chat, the right account.** The signed-in account is checked first. If Instagram opens a different chat than the one picked, nothing is removed there.
- **It stops by itself** when Instagram signs you out, asks you to confirm your account, blocks the action or asks to slow down.
- **One at a time.** DM Unsend and Live Like Me share the Instagram tab, so only one of them runs.
- **Watch stays quiet** about messages you remove this way. It still reports messages other people unsend.
- Message text never leaves the Instagram page. The app only sees counts and status words.

## Mutual Checker

It shows who doesn't follow back, who isn't followed back, and who is mutual.

- **Your own account** needs no check. It uses the lists Watch already read.
- **Anyone else:** type a username or paste a profile link, then choose **Check**. Instagram serves 25 accounts at a time and leaves some out, so the app reads each list a few times. An account with about 200 followers took three and a half minutes; thousands take much longer. You can leave the tab, and a notification tells you when it's done.
- **People you watch** are answered from Watch's lists when both were read in the last day.
- **Private accounts** you don't follow can't be checked.
- **Partial lists:** when the app couldn't get everyone, it says so above the result.
- **Copy list** copies the usernames shown. **Download CSV** saves all three lists.

A check has its own allowance of 600 requests an hour, so it doesn't hold up Watch. If Instagram asks to slow down, the check stops and Watch pauses too. Only the last result is kept, on your computer.
