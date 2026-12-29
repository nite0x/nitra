package model

// DispatchProviders lists the native local execution adapters. Discovery
// still checks each adapter's installation and enforcement capabilities.
func DispatchProviders() []string {
	return []string{ProviderCodex, ProviderAgy, ProviderCursor, ProviderOpenCode, ProviderPi}
}
