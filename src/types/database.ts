export type CadUnit = 'mm' | 'cm' | 'm' | 'in';
export type ScaleMode = 'uniform' | 'non_uniform';

export type ProfileRow = {
  id: string;
  email: string | null;
  full_name: string | null;
  avatar_url: string | null;
  preferred_unit: CadUnit;
  created_at: string;
  updated_at: string;
};

export type ProjectRow = {
  id: string;
  owner_id: string;
  name: string;
  description: string | null;
  original_filename: string;
  original_storage_path: string;
  original_size_bytes: number;
  original_bbox_x_mm: number | null;
  original_bbox_y_mm: number | null;
  original_bbox_z_mm: number | null;
  current_version_id: string | null;
  version_count: number;
  created_at: string;
  updated_at: string;
};

export type ProjectVersionRow = {
  id: string;
  project_id: string;
  owner_id: string;
  version_number: number;
  label: string | null;
  storage_path: string;
  size_bytes: number;
  scale_mode: ScaleMode;
  scale_x: number;
  scale_y: number;
  scale_z: number;
  target_x_mm: number;
  target_y_mm: number;
  target_z_mm: number;
  brep_valid: boolean;
  checksum_sha256: string | null;
  created_at: string;
};

export type Database = {
  public: {
    Tables: {
      profiles: {
        Row: ProfileRow;
        Insert: {
          id: string;
          email?: string | null;
          full_name?: string | null;
          avatar_url?: string | null;
          preferred_unit?: CadUnit;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          email?: string | null;
          full_name?: string | null;
          avatar_url?: string | null;
          preferred_unit?: CadUnit;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      projects: {
        Row: ProjectRow;
        Insert: {
          id?: string;
          owner_id: string;
          name: string;
          description?: string | null;
          original_filename: string;
          original_storage_path: string;
          original_size_bytes: number;
          original_bbox_x_mm?: number | null;
          original_bbox_y_mm?: number | null;
          original_bbox_z_mm?: number | null;
          current_version_id?: string | null;
          version_count?: number;
          created_at?: string;
          updated_at?: string;
        };
        Update: {
          id?: string;
          owner_id?: string;
          name?: string;
          description?: string | null;
          original_filename?: string;
          original_storage_path?: string;
          original_size_bytes?: number;
          original_bbox_x_mm?: number | null;
          original_bbox_y_mm?: number | null;
          original_bbox_z_mm?: number | null;
          current_version_id?: string | null;
          version_count?: number;
          created_at?: string;
          updated_at?: string;
        };
        Relationships: [];
      };
      project_versions: {
        Row: ProjectVersionRow;
        Insert: {
          id?: string;
          project_id: string;
          owner_id: string;
          version_number: number;
          label?: string | null;
          storage_path: string;
          size_bytes: number;
          scale_mode: ScaleMode;
          scale_x: number;
          scale_y: number;
          scale_z: number;
          target_x_mm: number;
          target_y_mm: number;
          target_z_mm: number;
          brep_valid?: boolean;
          checksum_sha256?: string | null;
          created_at?: string;
        };
        Update: {
          id?: string;
          project_id?: string;
          owner_id?: string;
          version_number?: number;
          label?: string | null;
          storage_path?: string;
          size_bytes?: number;
          scale_mode?: ScaleMode;
          scale_x?: number;
          scale_y?: number;
          scale_z?: number;
          target_x_mm?: number;
          target_y_mm?: number;
          target_z_mm?: number;
          brep_valid?: boolean;
          checksum_sha256?: string | null;
          created_at?: string;
        };
        Relationships: [];
      };
    };
    Views: {
      [_ in never]: never;
    };
    Functions: {
      allocate_project_version: {
        Args: {
          p_project_id: string;
          p_filename?: string | null;
        };
        Returns: {
          version_number: number;
          storage_path: string;
        }[];
      };
    };
    Enums: {
      [_ in never]: never;
    };
    CompositeTypes: {
      [_ in never]: never;
    };
  };
};
