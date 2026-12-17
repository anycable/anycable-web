# Exercism: 3 million coders, a team of three, and one day of WebSocket work in six years

December 16, 2026
{date}

[Exercism][] has helped more than 3 million people learn to code, for free, in 85 programming languages. The full-time team is three people. Yes, three!
{intro}

<div class="divider"></div>

Every time a student hits Run Tests, the result lands in their editor over a WebSocket, and AnyCable has served that WebSocket since 2020. That's about 130,000 connections and 570,000 broadcasts on a typical day. The time the team has spent on it in six years? About one day. Here's how that works, and how [Jeremy Walker][jeremy], Exercism's co-founder and CEO, upgraded to the latest AnyCable Pro in 45 minutes.

## Exercism by the numbers

[Exercism][] is a UK not-for-profit with a mission we love: “a place where anyone can learn and master programming for free, without ever feeling lost or stupid.” Their [impact page][impact] is a fun read. A few highlights, as of December 2026:

- 3,162,819 students
- 73,603,962 exercise submissions
- 418,013 mentoring discussions, with 19,603 volunteer mentors
- 85 programming languages, alphabetically from 8th to Zig
- 559,496,963 minutes of free education, which is more than 1,000 years, plus about 285,000 minutes every day
- 5,508 code contributors and 3 full-time staff

## Where real-time shows up

Behind the friendly UI sit 12 Action Cable channels. The star of the show is Run Tests: a student clicks it, a background job runs their code against the test suite, and the result streams straight into the editor. No refresh, no waiting around. The other channels keep the rest of the site live: new iterations and automated feedback on the solution page, mentoring chats between students and mentors, and notifications and reputation for everyone who's signed in.

<figure class="blog--figure">
  <img class="blog--media" src="/images/blog/exercism-editor.png" alt="The Exercism editor with test results for Ruby's Parallel Letter Frequency exercise: 13 tests passed, 1 failed" width="1600" height="761">
  <figcaption class="blog--caption">Test results stream into the editor the moment they're ready. 13 tests down, one to go: this student's Ractors aren't beating the sequential version yet.</figcaption>
</figure>

On a typical day that adds up to about 130,000 WebSocket connections (anywhere from 101,000 to 194,000) and 570,000 broadcasts. In the busiest minute of a recent week, Exercism sent 8,710 broadcasts, about 145 a second.

Does real-time matter that much for a learning site? Exercism found out the hard way. For a while, a bug in their JavaScript kept WebSockets from connecting properly, and students started writing in that the editor felt sluggish and slow. When the team dug in, WebSockets turned out to save at least 4 seconds per response compared to polling. “That felt very noticeable,” says Jeremy.

The newest live feature took half an hour. Exercism recently moved off Discourse to its own custom forum, and on day one the biggest request was “I want the pages to live update when someone posts.” Half an hour later, WebSockets were doing the job.

## Choosing AnyCable in 2020

AnyCable is one of the oldest parts of today's Exercism. In [June 2020][pr6], as one of the first pieces of the Exercism v3 rebuild, Jeremy added Action Cable, AnyCable and React in one go, on a contributor's tip. The setup is the classic one: the channels are plain Action Cable Ruby, and anycable-go, a Go server, holds the WebSocket connections.

> “We wanted Action Cable for a sense of responsiveness on the site, and AnyCable to be able to trust that it'll scale, perform well and be reliable. I think at the time it also meant using less memory, but my memory doesn't go that far back!”

<div class="blog--person">
  <img class="blog--person-photo" src="/images/blog/exercism-jeremy-walker.jpg" alt="Jeremy Walker" width="64" height="64">
  <div><strong>Jeremy Walker</strong><br>Co-founder and CEO, Exercism</div>
</div>

In November 2021, Exercism moved to AnyCable Pro, with Erik Schierboom, Exercism's Head of Open Source, leading the rollout. Jeremy's three reasons for Pro: less memory per connection, adaptive RPC concurrency (anycable-go tunes how many calls it sends to Rails at once to match the load), and “friendly support and help from Evil Martians.”

## Six years with a team of three

Here's the whole setup. anycable-go Pro 1.6.22 runs on AWS ECS as three tasks, each with half a vCPU and 1 GB of memory. Pub/sub goes through a single cache.t4g.micro Valkey 8.1 node, one of the smallest caches AWS offers. That's 1.5 vCPUs and 3 GB of memory in total, for 130,000 connections a day. The team ships on every merge to main, plus a scheduled deploy every two hours, and AnyCable rolls out with each one.

So how much of the team's week goes to the WebSocket layer? We asked Jeremy:

> “About 1 day over 6 years? Not sure if that's a bug or a feature for you in the post!”

It's a feature, Jeremy. It's the whole feature.

## From “how do I get it?” to “All upgraded” in 45 minutes

On 10 December, Jeremy emailed us: “I'm finally upgrading to the latest version of Pro. Could you tell me how to get it please?” We pointed him to [AnyCable+][plus], the platform that serves AnyCable Pro and managed AnyCable. A few minutes later he'd signed up and had, in his words, “a Claude doing the work of updating now.” Half an hour after that came the email every vendor loves to read: “All upgraded.”

The agent opened two pull requests. [The first][pr13547] made the channels turn away a subscription cleanly when its record doesn't exist yet. [The second][pr13548] bumped anycable-go Pro from 1.5.2 to 1.6.22 and pinned the version in the deploy workflow. Six new lines, one file, zero configuration changes.

And a bonus! Jeremy added: “That fixed an issue we had with 1.5.2.” When the editor opens, it subscribes to test results with a placeholder ID, before the real submission exists. The channel looked that ID up with `find_by!`, which raised an error, about 5,850 times a day. On anycable-go 1.5.x, a failed subscribe left a lock held on the connection, so the real subscription couldn't go through, and results reached the editor only through a check every 2 seconds. [AnyCable 1.6][changelog] releases that lock after a failed subscribe, and the channel no longer raises in the first place. Now each result streams into the editor the moment it's saved, and the difference is easy to notice.

## Three things to steal from Exercism

**Reject a subscription when its record is missing.** If `subscribed` looks up a record, call `reject` when it isn't there. The client gets a clear no, and the connection keeps working. Here's Exercism's test runs channel, trimmed:

```ruby
def subscribed
  submission = current_user.submissions.find_by(uuid: params[:submission_uuid])
  return reject unless submission

  stream_for submission.id
end
```

**Pin your AnyCable version.** Exercism's deploy names the exact AnyCable Pro version, so the next upgrade is a one-line diff: easy to review, easy to roll back.

**Moving between 1.x versions keeps your configuration.** Exercism went from 1.5 to 1.6 without touching a single setting: anycable-go 1.6 reads the same Redis, RPC and health-check options.

## What's next: live props in every tab

Exercism is moving most of the site to a React front end running inside Rails via Inertia, fully server-side rendered. WebSockets get an even bigger job there: they'll keep live props up to date, so doing something on one page updates the UI in all the other open tabs.

> “If you're a small Rails team, AnyCable is the part of the stack you get to forget about. We've spent about a day on it in six years, and we're about to lean on it more than ever.”

<div class="blog--person">
  <img class="blog--person-photo" src="/images/blog/exercism-jeremy-walker.jpg" alt="Jeremy Walker" width="64" height="64">
  <div><strong>Jeremy Walker</strong><br>Co-founder and CEO, Exercism</div>
</div>

Thank you, Jeremy, Erik and the whole Exercism crew, for six years together and for helping millions of people learn to code without ever feeling lost or stupid. We're proud to be a tiny part of it 💙

Running Action Cable in production and want it to feel this easy? Get AnyCable Pro on [AnyCable+][plus], or [drop us a line][contact] and tell us about your real-time features.

[Exercism]: https://exercism.org
[jeremy]: https://github.com/iHiD
[impact]: https://exercism.org/about/impact
[pr6]: https://github.com/exercism/website/pull/6
[plus]: https://plus.anycable.io
[pr13547]: https://github.com/exercism/website/pull/13547
[pr13548]: https://github.com/exercism/website/pull/13548
[changelog]: https://github.com/anycable/anycable/blob/master/CHANGELOG.md
[contact]: https://anycable.io/#custom-solutions
