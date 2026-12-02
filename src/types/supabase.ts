export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

type Table<Row, Insert, Update = Partial<Insert>> = {
  Row: Row;
  Insert: Insert;
  Update: Update;
  Relationships: [];
};

export interface Database {
  public: {
    Tables: {
      businesses: Table<
        {
          id: string;
          name: string;
          legal_name: string | null;
          currency_code: string;
          is_active: boolean;
          guard_version: number;
          created_by: string;
          created_at: string;
          updated_at: string;
        },
        {
          id?: string;
          name: string;
          legal_name?: string | null;
          currency_code: string;
          is_active?: boolean;
          created_by: string;
        },
        {
          name?: string;
          legal_name?: string | null;
          currency_code?: string;
          is_active?: boolean;
        }
      >;
      business_memberships: Table<
        {
          id: string;
          business_id: string;
          user_id: string;
          role: 'owner' | 'staff';
          is_active: boolean;
          joined_at: string;
        },
        {
          id?: string;
          business_id: string;
          user_id: string;
          role: 'owner' | 'staff';
          is_active?: boolean;
        }
      >;
      capabilities: Table<
        { code: string; description: string },
        { code: string; description: string },
        never
      >;
      role_capabilities: Table<
        { role: 'owner' | 'staff'; capability_code: string },
        { role: 'owner' | 'staff'; capability_code: string },
        never
      >;
      business_locations: Table<
        {
          id: string;
          business_id: string;
          name: string;
          address: string | null;
          is_default: boolean;
          is_active: boolean;
          created_at: string;
          updated_at: string;
        },
        {
          id?: string;
          business_id: string;
          name: string;
          address?: string | null;
          is_default?: boolean;
          is_active?: boolean;
        },
        never
      >;
      business_settings: Table<
        { business_id: string; settings: Json; updated_at: string },
        { business_id: string; settings?: Json },
        { settings?: Json }
      >;
      measurement_units: Table<
        {
          id: string;
          business_id: string;
          code: string;
          name: string;
          dimension: string;
          is_active: boolean;
          created_at: string;
        },
        {
          id?: string;
          business_id: string;
          code: string;
          name: string;
          dimension: string;
          is_active?: boolean;
        },
        { name?: string; dimension?: string; is_active?: boolean }
      >;
      products: Table<
        {
          id: string;
          business_id: string;
          name: string;
          description: string | null;
          sku: string | null;
          barcode: string | null;
          brand: string | null;
          category: string | null;
          supplier_name: string | null;
          base_unit_id: string;
          low_stock_threshold: number;
          is_active: boolean;
          revision: number;
          created_by: string;
          created_at: string;
          updated_at: string;
        },
        {
          id?: string;
          business_id: string;
          name: string;
          description?: string | null;
          sku?: string | null;
          barcode?: string | null;
          brand?: string | null;
          category?: string | null;
          supplier_name?: string | null;
          base_unit_id: string;
          low_stock_threshold?: number;
          is_active?: boolean;
          created_by: string;
        },
        {
          name?: string;
          description?: string | null;
          sku?: string | null;
          barcode?: string | null;
          brand?: string | null;
          category?: string | null;
          supplier_name?: string | null;
          low_stock_threshold?: number;
          is_active?: boolean;
        }
      >;
      product_units: Table<
        {
          id: string;
          business_id: string;
          product_id: string;
          unit_id: string;
          is_purchase_unit: boolean;
          is_sales_unit: boolean;
          retired_at: string | null;
          created_at: string;
        },
        {
          id?: string;
          business_id: string;
          product_id: string;
          unit_id: string;
          is_purchase_unit?: boolean;
          is_sales_unit?: boolean;
          retired_at?: string | null;
        },
        {
          is_purchase_unit?: boolean;
          is_sales_unit?: boolean;
          retired_at?: string | null;
        }
      >;
      inventory_opening_sessions: Table<
        {
          id: string; business_id: string; location_id: string; operation_id: string;
          actor_user_id: string; request_payload: Json; line_count: number; result: Json; posted_at: string;
        },
        {
          id?: string; business_id: string; location_id: string; operation_id: string;
          actor_user_id: string; request_payload: Json; line_count: number; result: Json;
        },
        never
      >;
      inventory_balances: Table<
        {
          business_id: string; location_id: string; product_id: string;
          sellable_valued_qty: number; sellable_unvalued_qty: number;
          quarantined_valued_qty: number; quarantined_unvalued_qty: number;
          carrying_value: number; revision: number; updated_at: string;
        },
        never,
        never
      >;
      inventory_movements: Table<
        {
          id: string; business_id: string; location_id: string; product_id: string;
          movement_type: string; operation_id: string; base_unit_id: string;
          sellable_valued_delta: number; sellable_unvalued_delta: number;
          quarantined_valued_delta: number; quarantined_unvalued_delta: number;
          carrying_value_delta: number; valuation_basis: string | null; valuation_note: string | null;
          actor_user_id: string; created_at: string;
        },
        never,
        never
      >;
      unit_conversion_versions: Table<
        {
          id: string;
          business_id: string;
          product_id: string;
          from_product_unit_id: string;
          to_product_unit_id: string;
          version: number;
          factor: number;
          recorded_reason: string;
          created_by: string;
          created_at: string;
        },
        {
          id?: string;
          business_id: string;
          product_id: string;
          from_product_unit_id: string;
          to_product_unit_id: string;
          version: number;
          factor: number;
          recorded_reason: string;
          created_by: string;
        },
        never
      >;
    };
    Views: {
      inventory_balance_summary: {
        Row: {
          business_id: string; location_id: string; product_id: string;
          sellable_valued_qty: number; sellable_unvalued_qty: number;
          quarantined_valued_qty: number; quarantined_unvalued_qty: number;
          physical_on_hand_qty: number; valued_qty: number; unvalued_qty: number;
          carrying_value: number; weighted_average_cost: number | null;
          revision: number; updated_at: string;
        };
        Relationships: [];
      };
    };
    Functions: {
      create_catalogue_product_idempotent: {
        Args: {
          p_operation_id: string;
          p_business_id: string;
          p_name: string;
          p_base_unit_id: string;
          p_description?: string | null;
          p_sku?: string | null;
          p_barcode?: string | null;
          p_brand?: string | null;
          p_category?: string | null;
          p_supplier_name?: string | null;
          p_low_stock_threshold?: number;
          p_dependency_operation_ids?: string[];
        };
        Returns: Json;
      };
      create_measurement_unit_idempotent: {
        Args: {
          p_operation_id: string;
          p_business_id: string;
          p_code: string;
          p_name: string;
          p_dimension: string;
          p_dependency_operation_ids?: string[];
        };
        Returns: Json;
      };
      attach_product_unit_idempotent: {
        Args: {
          p_operation_id: string;
          p_business_id: string;
          p_product_id: string;
          p_unit_id: string;
          p_is_purchase_unit: boolean;
          p_is_sales_unit: boolean;
          p_dependency_operation_ids?: string[];
        };
        Returns: Json;
      };
      retire_product_unit_idempotent: {
        Args: {
          p_operation_id: string;
          p_business_id: string;
          p_product_id: string;
          p_product_unit_id: string;
          p_dependency_operation_ids?: string[];
        };
        Returns: Json;
      };
      create_unit_conversion_version_idempotent: {
        Args: {
          p_operation_id: string;
          p_business_id: string;
          p_product_id: string;
          p_from_product_unit_id: string;
          p_to_product_unit_id: string;
          p_factor: number | string;
          p_recorded_reason: string;
          p_dependency_operation_ids?: string[];
        };
        Returns: Json;
      };
      update_catalogue_product_idempotent: {
        Args: {
          p_operation_id: string;
          p_business_id: string;
          p_product_id: string;
          p_expected_revision: number;
          p_name: string;
          p_description: string | null;
          p_sku: string | null;
          p_barcode: string | null;
          p_brand: string | null;
          p_category: string | null;
          p_supplier_name: string | null;
          p_low_stock_threshold: number;
        };
        Returns: Json;
      };
      post_inventory_opening_idempotent: {
        Args: { p_operation_id: string; p_business_id: string; p_location_id: string; p_lines: Json };
        Returns: Json;
      };
      create_business: {
        Args: {
          p_name: string;
          p_currency_code: string;
          p_default_location_name?: string;
          p_legal_name?: string | null;
        };
        Returns: { business_id: string; location_id: string }[];
      };
    };
    Enums: Record<string, never>;
    CompositeTypes: Record<string, never>;
  };
}
