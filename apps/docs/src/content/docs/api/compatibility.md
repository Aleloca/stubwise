---
title: Compatibility
description: What Stubwise promises about the public API, how deprecations are announced, and how the promise is checked.
---

The public API changes **only by adding**. What you build on it keeps working
until something is deprecated, announced, and its sunset date has passed.

## Additive changes: tolerate them

These can happen at any release, without notice:

- a new operation;
- a new **optional** field or parameter in a request;
- a new field in a response;
- a new value in an enum of a response.

Write clients that **ignore fields they don't know** and handle an enum value
they don't know (show it as «other», skip it, log it) instead of failing.

## Deprecation

Removing something, renaming it, or making a request field required happens
only after a deprecation:

1. the spec marks it: `deprecated: true` with `x-deprecated-since` and
   `x-sunset` (on an operation or a field), `x-deprecated-values` (on enum
   values), `x-becomes-required` (on a request field that will become required);
2. every response of the affected operations carries two headers:

   ```http
   Deprecation: @1796601600
   Sunset: Sun, 07 Mar 2027 00:00:00 GMT
   ```

   (`Deprecation` is the date the deprecation started, as a Unix timestamp;
   `Sunset` is the date after which the thing can go);
3. the [changelog](/docs/api/changelog/) lists it with its sunset date;
4. the sunset is **at least 3 months** after the deprecation is published.

After the sunset, the deprecated thing can be removed in any release.

## What the promise does not cover

- Parts of a response marked `x-stubwise-opaque` (for example the flow of an
  automation): the field is there, but its inner shape is not described and can
  change.
- The `message` of an error: it is for humans. Use the `code` (see
  [Errors](/docs/api/errors/)).
- Routes that are not in the public spec.

## How it is checked

The spec of the public API is frozen in the repository. On every change, CI
compares the frozen copy with the spec generated from the code, and the
previous copy with the new one: a change that removes or tightens something not
deprecated with a past sunset fails the build, and every change must have its
entry in the changelog.
