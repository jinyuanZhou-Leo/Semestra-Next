import { useUser } from '../useAuth'
import { PasskeysSection } from './PasskeysSection'
import { ProfileSection } from './ProfileSection'
import { SessionsSection, SignOutSection } from './SessionsSection'
import { SignInMethodsSection } from './SignInMethodsSection'

// The account sections as settings-framework components (M11 hosts them; the title and
// description come from the manifest).

export function ProfileSettings() {
  return <ProfileSection user={useUser()} />
}

export function SignInMethodsSettings() {
  return <SignInMethodsSection user={useUser()} />
}

export function SessionsSettings() {
  return <SessionsSection />
}

export function PasskeysSettings() {
  return <PasskeysSection />
}

export function SignOutSettings() {
  return <SignOutSection />
}
