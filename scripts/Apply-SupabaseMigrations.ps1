$ErrorActionPreference = 'Stop'

$projectRef = 'tutkooacbgpgjzrfaegx'
$poolerHost = 'aws-1-ap-northeast-1.pooler.supabase.com'
$poolerUser = "postgres.$projectRef"
$securePassword = Read-Host 'Enter the database password (input is hidden)' -AsSecureString
$passwordPtr = [IntPtr]::Zero
$plainPassword = $null
$remoteUrl = $null

try {
    $passwordPtr = [Runtime.InteropServices.Marshal]::SecureStringToBSTR($securePassword)
    $plainPassword = [Runtime.InteropServices.Marshal]::PtrToStringBSTR($passwordPtr)
    $encodedPassword = [Uri]::EscapeDataString($plainPassword)
    $remoteUrl = "postgresql://${poolerUser}:${encodedPassword}@${poolerHost}:5432/postgres?sslmode=require"

    Write-Host 'Checking pending SafeStay migrations against the confirmed Supabase project...'
    & npx.cmd --yes supabase@latest db push --remote=$remoteUrl --dry-run
    if ($LASTEXITCODE -ne 0) {
        throw 'Migration dry run failed. No migrations were applied.'
    }

    Write-Host 'Applying migrations 0001-0008...'
    & npx.cmd --yes supabase@latest db push --remote=$remoteUrl --yes
    if ($LASTEXITCODE -ne 0) {
        throw 'Migration push failed. Review the CLI output before retrying.'
    }

    Write-Host 'SafeStay migrations applied successfully.'
}
finally {
    if ($passwordPtr -ne [IntPtr]::Zero) {
        [Runtime.InteropServices.Marshal]::ZeroFreeBSTR($passwordPtr)
    }
    $plainPassword = $null
    $encodedPassword = $null
    $remoteUrl = $null
    $securePassword.Dispose()
}
